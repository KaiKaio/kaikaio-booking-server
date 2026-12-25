-- A14 修复：配置同步增量游标改为服务端单调序列
-- 对应 issue #22。rev 由 InnoDB AUTO_INCREMENT 分配，全局单调，
-- 不受客户端时钟偏差与并发窗口影响。
-- 注意：一表只能有一个主键，先删旧主键再把 rev 设为新主键；
-- 原 id 列保留为普通列（仅为兼容，不再承担唯一性职责）。
-- id 原为 AUTO_INCREMENT，需同时去掉其自增属性，否则一表出现两个自增列。
-- 旧索引 idx_user_updated 本单保留不动，pull 已不使用，可后续清理。
ALTER TABLE `config_sync`
  DROP PRIMARY KEY,
  MODIFY COLUMN `id` INT UNSIGNED NOT NULL,
  ADD COLUMN `rev` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY FIRST,
  ADD INDEX `idx_user_rev` (`user_id`, `rev`);
