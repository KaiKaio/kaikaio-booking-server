-- Issue #34 会话登记表：登出撤销与设备管理
CREATE TABLE IF NOT EXISTS `user_session` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` VARCHAR(64) NOT NULL COMMENT '用户ID',
  `jti` VARCHAR(64) DEFAULT NULL COMMENT 'JWT jti；token 无 jti 时为 NULL',
  `token_hash` CHAR(64) NOT NULL COMMENT 'sha256(access token)，用于无 jti token 的精确撤销匹配',
  `device` VARCHAR(128) DEFAULT NULL COMMENT '设备描述（User-Agent 截断）',
  `ip` VARCHAR(45) DEFAULT NULL COMMENT '登录 IP',
  `expires_at` DATETIME NOT NULL COMMENT 'token 过期时间（payload.exp）',
  `revoked` TINYINT NOT NULL DEFAULT 0 COMMENT '0=有效 1=已撤销',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_token_hash` (`token_hash`),
  INDEX `idx_user_revoked` (`user_id`, `revoked`),
  INDEX `idx_jti` (`jti`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户会话/设备表（#34）';
