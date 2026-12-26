-- Issue #33 多账本能力真正落地
-- 部署顺序：先执行本迁移，再发布新代码（book_id 有 DEFAULT 0，旧代码可正常读写）。
-- 大表提醒：bill 表 ALTER 请选低峰期执行；MySQL 8.0.36 下 ADD COLUMN 常量默认值可走 INPLACE/INSTANT。
-- 执行前确认：SHOW INDEX FROM bill; 确认 idx_user_date、uk_user_recurring 实际存在且名字一致（历史手工飘移时按线上实际名改 DROP INDEX）。
-- 执行后校验：SELECT COUNT(*) FROM bill WHERE book_id <> 0; 应为 0。

-- 1. bill 增加账本维度 + 复合索引 + 周期唯一键加入 book_id
ALTER TABLE `bill`
  ADD COLUMN `book_id` INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '账本ID，0=默认账本' AFTER `user_id`;
ALTER TABLE `bill`
  ADD INDEX `idx_user_book_date` (`user_id`, `book_id`, `date`);
ALTER TABLE `bill`
  DROP INDEX `uk_user_recurring`,
  ADD UNIQUE KEY `uk_user_book_recurring` (`user_id`, `book_id`, `recurring_cfg_id`, `recurring_due_date`);

-- 2. budget 增加账本维度，唯一键加入 book_id
ALTER TABLE `budget`
  ADD COLUMN `book_id` INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '账本ID，0=默认账本' AFTER `user_id`;
ALTER TABLE `budget`
  DROP INDEX `uk_user_scope_category`,
  ADD UNIQUE KEY `uk_user_book_scope_category` (`user_id`, `book_id`, `scope`, `category_id`);

-- 3. budget_monthly 增加账本维度，唯一键与索引加入 book_id
ALTER TABLE `budget_monthly`
  ADD COLUMN `book_id` INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '账本ID，0=默认账本' AFTER `user_id`;
ALTER TABLE `budget_monthly`
  DROP INDEX `uk_user_month_scope_category`,
  ADD UNIQUE KEY `uk_user_book_month_scope_category` (`user_id`, `book_id`, `month`, `scope`, `category_id`),
  ADD INDEX `idx_user_book_month` (`user_id`, `book_id`, `month`);

-- 旧数据说明：所有历史行 book_id 由 DEFAULT 0 落为默认账本，无需 UPDATE 回填。
-- 回滚（仅在新账本无数据写入时执行）：
-- ALTER TABLE `bill` DROP INDEX `uk_user_book_recurring`, ADD UNIQUE KEY `uk_user_recurring` (`user_id`, `recurring_cfg_id`, `recurring_due_date`), DROP INDEX `idx_user_book_date`, DROP COLUMN `book_id`;
-- ALTER TABLE `budget` DROP INDEX `uk_user_book_scope_category`, ADD UNIQUE KEY `uk_user_scope_category` (`user_id`, `scope`, `category_id`), DROP COLUMN `book_id`;
-- ALTER TABLE `budget_monthly` DROP INDEX `uk_user_book_month_scope_category`, DROP INDEX `idx_user_book_month`, ADD UNIQUE KEY `uk_user_month_scope_category` (`user_id`, `month`, `scope`, `category_id`), DROP COLUMN `book_id`;
