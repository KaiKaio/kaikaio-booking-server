-- P17 普通账单新增幂等（client_local_id）
-- 对应工单：#17
-- 用途：普通账单落库 client_local_id 并加 (user_id, client_local_id) 唯一键，
-- 避免 POST /api/bill/add 响应超时/中断后客户端带同一 client_local_id 重试产生重复账单。
-- 说明：
-- 1. 唯一键仅约束非 NULL 行，历史数据两列为 NULL 不受影响；
-- 2. 账单为物理删除，删除后同一 client_local_id 允许重新新增。
ALTER TABLE `bill`
  ADD COLUMN `client_local_id` VARCHAR(128) DEFAULT NULL COMMENT '客户端本地ID，用于新增幂等';
ALTER TABLE `bill`
  ADD UNIQUE KEY `uk_user_client_local_id` (`user_id`, `client_local_id`);
