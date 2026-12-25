-- B1 优化：账单查询复合索引（issue #23）
-- 部署顺序：先在数据库执行本迁移，再发布新代码。
-- 大表执行 ALTER 时请选择低峰期，避免长时间锁表/占用 IO 影响线上请求。
-- 用途：列表/统计按 (user_id, date) 范围过滤排序；连记按日聚合。
-- 说明：bill 表现有索引见生产库 SHOW INDEX；若已存在同列前缀索引可跳过。
ALTER TABLE `bill`
  ADD INDEX `idx_user_date` (`user_id`, `date`);
