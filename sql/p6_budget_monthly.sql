-- Issue #32 月度预算快照表
CREATE TABLE IF NOT EXISTS `budget_monthly` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` VARCHAR(64) NOT NULL COMMENT '用户ID',
  `month` CHAR(7) NOT NULL COMMENT '预算月份 YYYY-MM',
  `scope` VARCHAR(16) NOT NULL COMMENT '预算维度：total/category',
  `category_id` INT NOT NULL DEFAULT 0 COMMENT '分类ID，scope=total 时为 0',
  `amount` DECIMAL(12,2) NOT NULL COMMENT '该月预算金额',
  `carried_in` DECIMAL(12,2) NOT NULL DEFAULT 0.00 COMMENT '结余滚入金额（仅 total 有意义）',
  `updated_at` BIGINT NOT NULL COMMENT '更新时间（毫秒时间戳）',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_user_month_scope_category` (`user_id`, `month`, `scope`, `category_id`),
  INDEX `idx_user_month` (`user_id`, `month`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='月度预算快照表';
