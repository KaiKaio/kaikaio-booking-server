// 用户相关类型
export interface User {
  id?: number;
  username: string;
  password: string;
  signature?: string;
  avatar?: string;
  user_id?: string;
}

// API 响应格式
export interface ApiResponse<T = any> {
  code: number;
  msg?: string;
  message?: string;
  data?: T;
}

// 账单类型
export interface Bill {
  id?: number;
  user_id: number;
  book_id?: number; // 账本ID，0=默认账本
  type_id: number;
  type_name?: string;
  amount: number;
  date: string;
  pay_type: number; // 1: 支出, 2: 收入
  remark?: string;
  client_local_id?: string; // 客户端本地ID
  create_time?: number;
  recurring_cfg_id?: string | null; // 周期账单配置ID（remark 中提取）
  recurring_due_date?: string | null; // 周期账单账期 YYYY-MM-DD
  deleted_at?: string | null; // 软删除时间（"YYYY-MM-DD HH:mm:ss"）；null/未返回=正常
  version?: number; // 行版本号，每次写操作 +1；新插入为 0
}

export interface TrashBill extends Bill {
  expire_at: string;
}

// 预算配置类型
export interface Budget {
  id?: number;
  user_id: string | number;
  book_id?: number; // 账本ID，0=默认账本
  scope: 'total' | 'category'; // total: 月度总预算, category: 分类预算
  category_id: number; // scope=total 时为 0
  amount: number;
  updated_at: number; // 毫秒时间戳
}

// 配置同步条目（类型化 KV 同步）
export interface ConfigSyncItem {
  id?: number;
  user_id?: string | number;
  type: string; // recurring_bill / bill_template / reminder_settings
  config_id: string; // 客户端配置ID
  payload: any; // JSON 透传
  deleted: boolean;
  updated_at: number; // 客户端版本时间戳（毫秒）
}

// 连记数据统计
export interface StreakData {
  currentStreak: number;
  longestStreak: number;
  totalDays: number;
  checkedToday: boolean;
  milestonesReached: number[];
}

// 账单类型
export interface BillType {
  id?: number;
  name: string;
  type: number; // 1: 支出, 2: 收入
  icon?: string;
  user_id: string; // 所属用户ID，0或特定值表示系统预设模板
  is_system?: number; // 是否是系统初始化自带的
  is_delete?: number; // 软删除标识（未删除：0，已删除：1）
}

// 账本类型
export interface Book {
  id?: number;
  user_id: number;
  name: string;
  description?: string;
}

// 笔记类型
export interface Note {
  id?: number;
  user_id: number;
  content: string;
  create_time?: number;
  update_time?: number;
}

// JWT 解码后的用户信息
export interface JwtPayload {
  id: number;
  username: string;
  userid?: number;
  iat?: number;
  exp?: number;
}

// MySQL 查询结果
export interface MysqlResult {
  fieldCount: number;
  affectedRows: number;
  insertId: number;
  serverStatus: number;
  warningCount: number;
  message: string;
  protocol41: boolean;
  changedRows: number;
}
