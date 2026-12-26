-- Issue #37 [B9] bill.pay_type / bill.amount 由 VARCHAR(255) 存数值迁移为强类型列
-- 根因：历史 schema 用 VARCHAR(255) 存数值，与 API 契约（pay_type=integer enum{1,2} / amount=number）根因不一致；
--       类型一致此前只能靠 service 层 normalizePayType/normalizeAmount 在出口兜底（#19）。
-- 部署顺序：本迁移与应用代码无强依赖（service 归一化保留为防御边界）；建议低峰期先备份+校验再执行 ALTER。
-- 大表提醒：VARCHAR -> TINYINT/DECIMAL 属于类型变更，MySQL 无法 INPLACE，会重建表并在 ALTER 期间阻塞写入；
--           数据量大或要求零停机时请改用 gh-ost / pt-online-schema-change，按同样目标列类型执行。
-- 说明：迁移后 mysql2 仍会按默认配置把 DECIMAL（含 SUM 聚合）返回为 string，因此 normalizeAmount 必须保留；
--       pay_type 变为 TINYINT 后 mysql2 直接返回 number，normalizePayType 作为脏值/兼容兜底保留。

-- ========== 0. 全量备份 bill 表 ==========
CREATE TABLE `bill_backup_p10` LIKE `bill`;
INSERT INTO `bill_backup_p10` SELECT * FROM `bill`;
-- 备份行数核对：bill_rows 与 backup_rows 必须一致
SELECT (SELECT COUNT(*) FROM `bill`) AS bill_rows,
       (SELECT COUNT(*) FROM `bill_backup_p10`) AS backup_rows;

-- ========== 1. 迁移前数据校验（任一脏值计数必须为 0，否则先人工清洗再迁移） ==========
-- 1.1 pay_type 取值分布（预期仅 1/2 两种）
SELECT pay_type, COUNT(*) AS cnt FROM `bill` GROUP BY pay_type ORDER BY cnt DESC;
-- 1.2 pay_type 脏值：NULL / 空串 / 非 1、2
SELECT COUNT(*) AS dirty_pay_type FROM `bill`
WHERE pay_type IS NULL OR TRIM(pay_type) NOT IN ('1', '2');
-- 1.3 amount 脏值：NULL / 空串 / 非合法数值 / 超过两位小数（迁移会被四舍五入）
SELECT COUNT(*) AS dirty_amount FROM `bill`
WHERE amount IS NULL
   OR TRIM(amount) = ''
   OR TRIM(amount) NOT REGEXP '^-?[0-9]+(\\.[0-9]{1,2})?$';
-- 1.4 amount 越界：DECIMAL(14,2) 上限 999999999999.99（12 位整数 + 2 位小数）
SELECT COUNT(*) AS overflow_amount FROM `bill`
WHERE TRIM(amount) REGEXP '^-?[0-9]+(\\.[0-9]{1,2})?$'
  AND ABS(CAST(TRIM(amount) AS DECIMAL(30,2))) > 999999999999.99;
-- 1.5 精度损失确认：存在 3 位及以上小数的行会被 DECIMAL(14,2) 四舍五入，需确认业务可接受
SELECT COUNT(*) AS scale_loss_amount FROM `bill`
WHERE TRIM(amount) REGEXP '^-?[0-9]+\\.[0-9]{3,}$';

-- ========== 2. 迁移：pay_type -> TINYINT，amount -> DECIMAL(14,2) ==========
ALTER TABLE `bill`
  MODIFY COLUMN `pay_type` TINYINT NOT NULL DEFAULT 1 COMMENT '收支类型：1=支出，2=收入',
  MODIFY COLUMN `amount` DECIMAL(14,2) NOT NULL DEFAULT 0.00 COMMENT '金额（元，两位小数）';

-- 迁移后校验：
-- 2.1 列类型：pay_type=TINYINT / amount=DECIMAL(14,2)
SHOW COLUMNS FROM `bill` WHERE Field IN ('pay_type', 'amount');
-- 2.2 行数一致
SELECT (SELECT COUNT(*) FROM `bill`) AS bill_rows_after,
       (SELECT COUNT(*) FROM `bill_backup_p10`) AS bill_rows_before;
-- 2.3 全量逐行比对金额/类型无损（预期 0）
SELECT COUNT(*) AS mismatched_rows
FROM `bill` b
JOIN `bill_backup_p10` k ON k.id = b.id
WHERE b.pay_type <> CAST(TRIM(k.pay_type) AS UNSIGNED)
   OR b.amount <> CAST(TRIM(k.amount) AS DECIMAL(14,2));
-- 2.4 确认无误后清理备份表（建议保留至上线观察期结束）：
-- DROP TABLE `bill_backup_p10`;

-- ========== 3. 回滚（先停写/回退应用，再执行） ==========
-- 3.1 恢复旧列类型（保留原值以备份表为准）
-- ALTER TABLE `bill`
--   MODIFY COLUMN `pay_type` VARCHAR(255) DEFAULT NULL COMMENT '收支类型',
--   MODIFY COLUMN `amount` VARCHAR(255) DEFAULT NULL COMMENT '金额';
-- 3.2 从备份表恢复原始字符串值
-- UPDATE `bill` b JOIN `bill_backup_p10` k ON k.id = b.id
-- SET b.pay_type = k.pay_type, b.amount = k.amount;
-- 3.3 核对后清理备份表：DROP TABLE `bill_backup_p10`;

-- ========== 4. 其他表同类问题评估 ==========
-- 仓库已有建表语句的表均已是强类型，无 varchar 存数值问题：
--   budget.amount / budget_monthly.amount / budget_monthly.carried_in -> DECIMAL(12,2)（p3/p6）
--   config_sync.updated_at -> BIGINT，deleted -> TINYINT（p3）
--   habit_milestone.milestone -> INT（p3）
--   user_session.revoked -> TINYINT（p7）
--   api_logs.status -> SMALLINT，duration -> INT（api_logs.sql）
-- 历史遗留表（bill 其余列、type、note 等）未在仓库留存建表语句，需在线上用以下 SQL 巡检确认；
-- 若发现同类问题另立工单按本迁移模式处理（如 type.type/is_system/is_delete 若为 varchar）：
-- SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE
-- FROM INFORMATION_SCHEMA.COLUMNS
-- WHERE TABLE_SCHEMA = DATABASE()
--   AND DATA_TYPE IN ('varchar', 'char', 'text')
--   AND COLUMN_NAME NOT IN ('user_id')
--   AND (COLUMN_NAME LIKE '%amount%' OR COLUMN_NAME LIKE '%type%'
--        OR COLUMN_NAME LIKE '%num%' OR COLUMN_NAME LIKE '%count%'
--        OR COLUMN_NAME LIKE '%time%' OR COLUMN_NAME LIKE '%id%')
-- ORDER BY TABLE_NAME, COLUMN_NAME;
-- 注意：bill.user_id 为 Mongo ObjectId 字符串，属设计内，不迁移。
