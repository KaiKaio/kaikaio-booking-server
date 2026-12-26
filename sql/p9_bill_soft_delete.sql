-- Issue #30 账单软删除 + 回收站
-- 部署顺序：先执行本迁移，再发布新代码。
--   - 旧代码不读取 deleted_at/version，迁移后可继续运行；新代码依赖 deleted_at 列，必须先迁移。
-- 大表提醒：bill 表 ALTER 请选低峰期执行；MySQL 8.0.36 下 ADD COLUMN 常量默认值可走 INPLACE/INSTANT，ADD INDEX 为 INPLACE。
-- 执行前确认：SHOW INDEX FROM bill; 确认不存在 idx_user_book_deleted；确认 uk_user_book_recurring / uk_user_client_local_id 名称与线上一致（本迁移不改这两个唯一键）。
-- 说明：删除行（deleted_at IS NOT NULL）继续持有 uk_user_book_recurring 与 uk_user_client_local_id 唯一键，
--       作为 tombstone 阻止周期账期被重复生成、阻止旧设备用同一 client_local_id 复活已删账单；
--       彻底删除（purge）或过期清除后唯一键才释放。
-- 旧语义变更记录：p3「物理删除后同一 (cfg,due) 允许重新生成」与 p4「删除后同一 client_local_id 允许重新新增」
--       在软删后改为「墓碑持有唯一键期间不可重建/重放新增，restore 不冲突，purge 或 30 天过期清除后才释放」。
ALTER TABLE `bill`
  ADD COLUMN `deleted_at` DATETIME DEFAULT NULL COMMENT '软删除时间（NULL=正常；回收站保留30天）',
  ADD COLUMN `version` INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '行版本号（每次写操作+1，供多端同步冲突判定）',
  ADD INDEX `idx_user_book_deleted` (`user_id`, `book_id`, `deleted_at`, `date`);

-- 回填：无。历史行 deleted_at 由 DEFAULT NULL、version 由 DEFAULT 0 自动落值，无需 UPDATE。
-- 迁移后校验：
--   SELECT COUNT(*) FROM bill WHERE deleted_at IS NOT NULL;  -- 应为 0
--   SELECT COUNT(*) FROM bill WHERE version <> 0;           -- 应为 0
--   SHOW CREATE TABLE bill;                                 -- 确认两列与 idx_user_book_deleted
--
-- 回滚（先备份/处理回收站数据；直接 DROP deleted_at 会把墓碑行重新变成正常账单！）：
--   -- 如需保留墓碑：先 SELECT * FROM bill WHERE deleted_at IS NOT NULL 导出；
--   -- 确认可丢弃后：DELETE FROM bill WHERE deleted_at IS NOT NULL;
--   ALTER TABLE `bill` DROP INDEX `idx_user_book_deleted`, DROP COLUMN `version`, DROP COLUMN `deleted_at`;
