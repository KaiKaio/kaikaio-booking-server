-- P3 阶段四「激励与心智」相关表结构
-- 对应文档：BACKEND_API_P3.md

-- 1. 预算配置表（月度总预算 + 分类预算）
CREATE TABLE IF NOT EXISTS `budget` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` VARCHAR(64) NOT NULL COMMENT '用户ID',
  `scope` VARCHAR(16) NOT NULL COMMENT '预算维度：total=月度总预算，category=分类预算',
  `category_id` INT NOT NULL DEFAULT 0 COMMENT '分类ID，scope=total 时为 0',
  `amount` DECIMAL(12,2) NOT NULL COMMENT '预算金额',
  `updated_at` BIGINT NOT NULL COMMENT '更新时间（毫秒时间戳）',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_user_scope_category` (`user_id`, `scope`, `category_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='预算配置表';

-- 2. 配置同步表（类型化 KV 同步：周期账单/快捷模板/提醒设置）
CREATE TABLE IF NOT EXISTS `config_sync` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` VARCHAR(64) NOT NULL COMMENT '用户ID',
  `type` VARCHAR(32) NOT NULL COMMENT '配置类型：recurring_bill/bill_template/reminder_settings',
  `config_id` VARCHAR(128) NOT NULL COMMENT '客户端配置ID',
  `payload` LONGTEXT COMMENT '配置内容（JSON 字符串，后端透传不解析）',
  `deleted` TINYINT NOT NULL DEFAULT 0 COMMENT '软删标记：0=正常，1=已删除',
  `updated_at` BIGINT NOT NULL COMMENT '客户端版本时间戳（毫秒，LWW 冲突判定依据）',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_user_type_config` (`user_id`, `type`, `config_id`),
  INDEX `idx_user_updated` (`user_id`, `updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='客户端配置同步表';

-- 3. 习惯激励里程碑表（每个档位对每个用户只生效一次）
CREATE TABLE IF NOT EXISTS `habit_milestone` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` VARCHAR(64) NOT NULL COMMENT '用户ID',
  `milestone` INT NOT NULL COMMENT '里程碑档位：7/30/100/365',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '达成时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_user_milestone` (`user_id`, `milestone`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='记账习惯里程碑表';

-- 4. 账单表改造：周期账单幂等字段
-- 唯一键仅约束非 NULL 行，普通账单两列为 NULL 不受影响；
-- 账单为物理删除，删除后同一 (cfg, due) 允许再次生成。
ALTER TABLE `bill`
  ADD COLUMN `recurring_cfg_id` VARCHAR(128) DEFAULT NULL COMMENT '周期账单配置ID（remark 中提取）',
  ADD COLUMN `recurring_due_date` DATE DEFAULT NULL COMMENT '周期账单账期（remark 中提取）',
  ADD UNIQUE KEY `uk_user_recurring` (`user_id`, `recurring_cfg_id`, `recurring_due_date`);
