import { Service } from 'egg';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import { StreakData } from '../types';

dayjs.extend(utc);
dayjs.extend(timezone);

// 里程碑固定档位
const MILESTONES = [ 7, 30, 100, 365 ];

export default class HabitService extends Service {
  private checkDatabase(): boolean {
    if (!this.app.mysql) {
      this.logger.warn('Database is disabled');
      return false;
    }
    return true;
  }

  // 获取用户全部有效记账日（自然日有 ≥1 笔账单），返回 YYYY-MM-DD 升序数组
  async getRecordDays(user_id: string | number): Promise<string[] | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      // 先取最早账单日（MIN(date) 可走 (user_id, date) 索引）
      const minSql = 'SELECT MIN(date) AS min_date FROM bill WHERE user_id = ? AND deleted_at IS NULL';
      const minResult = await app.mysql.query(minSql, [ user_id ]);
      const minDate = minResult && minResult.length ? (minResult[0] as any).min_date : null;
      // 无账单直接返回空数组，保持与原 DISTINCT 查询一致的行为
      if (!minDate) return [];

      // 按自然日范围扫描（利用 (user_id, date) 复合索引，避免 DATE(date) 包裹列导致全表扫描）
      const start = dayjs(minDate).format('YYYY-MM-DD 00:00:00');
      const end = dayjs().add(1, 'day').format('YYYY-MM-DD 00:00:00');
      const rangeSql = `
        SELECT MIN(date) AS day FROM bill
        WHERE user_id = ? AND date >= ? AND date < ? AND deleted_at IS NULL
        GROUP BY DATE(date)
        ORDER BY MIN(date)
      `;
      const result = await app.mysql.query(rangeSql, [ user_id, start, end ]);
      return result.map((item: any) => dayjs(item.day).format('YYYY-MM-DD'));
    } catch (error: any) {
      this.logger.error('Service - Habit - getRecordDays - Error:', error.message);
      return null;
    }
  }

  /**
   * 计算连记数据
   * 规则：
   * 1. 自然日有 ≥1 笔账单记为有效记账日；
   * 2. currentStreak 从今天（今天无记录则从昨天）向前累计；
   * 3. 断签容错：允许 1 天宽限，单个空缺日跳过继续累计（空缺日不计天数）；
   * 4. longestStreak 同样应用宽限规则；
   * 5. totalDays 为累计有效记账日总数。
   * @param {string[]} recordDays 有效记账日升序数组（YYYY-MM-DD）
   * @param {string} timezoneStr IANA 时区名，用于判定“今天”
   * @return {Omit<StreakData, 'milestonesReached'>} 连记统计结果
   */
  computeStreak(recordDays: string[], timezoneStr: string): Omit<StreakData, 'milestonesReached'> {
    const daySet = new Set(recordDays);
    let today: string;
    try {
      // 以用户设备时区判定“今天”，非法时区兜底服务器本地时间
      today = dayjs().tz(timezoneStr).format('YYYY-MM-DD');
    } catch (e) {
      today = dayjs().format('YYYY-MM-DD');
    }

    // 当前连记：从今天（若今天无记录则从昨天）向前遍历
    let currentStreak = 0;
    let cursor = today;
    if (!daySet.has(cursor)) {
      cursor = dayjs(cursor).subtract(1, 'day').format('YYYY-MM-DD');
    }
    while (daySet.has(cursor)) {
      currentStreak += 1;
      cursor = dayjs(cursor).subtract(1, 'day').format('YYYY-MM-DD');
      // 单天宽限：空缺 1 天但再前一天有记录，则跳过空缺日继续累计
      if (!daySet.has(cursor)) {
        const prev = dayjs(cursor).subtract(1, 'day').format('YYYY-MM-DD');
        if (daySet.has(prev)) {
          cursor = prev;
        }
      }
    }

    // 历史最长连记：升序遍历，相邻间隔 1 天连续、2 天按宽限续接，否则断开
    let longestStreak = 0;
    let run = 0;
    let prevDay = '';
    for (const day of recordDays) {
      if (!prevDay) {
        run = 1;
      } else {
        const diff = dayjs(day).diff(dayjs(prevDay), 'day');
        run = diff <= 2 ? run + 1 : 1;
      }
      longestStreak = Math.max(longestStreak, run);
      prevDay = day;
    }

    return {
      currentStreak,
      longestStreak,
      totalDays: recordDays.length,
      checkedToday: daySet.has(today),
    };
  }

  // 查询已达成的里程碑档位
  async getReachedMilestones(user_id: string | number): Promise<number[] | null> {
    if (!this.checkDatabase()) return null;
    const { app } = this;
    try {
      const result = await app.mysql.query(
        'SELECT milestone FROM habit_milestone WHERE user_id = ?',
        [ user_id ]
      );
      return result.map((item: any) => Number(item.milestone));
    } catch (error: any) {
      this.logger.error('Service - Habit - getReachedMilestones - Error:', error.message);
      return null;
    }
  }

  // 持久化新达成的里程碑（唯一键保证每档只生效一次）
  async saveMilestones(user_id: string | number, milestones: number[]): Promise<boolean> {
    if (!this.checkDatabase() || milestones.length === 0) return true;
    const { app } = this;
    try {
      for (const milestone of milestones) {
        await app.mysql.query(
          'INSERT IGNORE INTO habit_milestone (user_id, milestone) VALUES (?, ?)',
          [ user_id, milestone ]
        );
      }
      return true;
    } catch (error: any) {
      this.logger.error('Service - Habit - saveMilestones - Error:', error.message);
      return false;
    }
  }

  // 汇总连记数据（checkIn / streak 共用）
  async getStreakData(user_id: string | number, timezoneStr: string): Promise<StreakData | null> {
    const recordDays = await this.getRecordDays(user_id);
    if (!recordDays) return null;
    const streak = this.computeStreak(recordDays, timezoneStr);
    return { ...streak, milestonesReached: [] };
  }

  // 打卡：计算连记并返回本次新达成的里程碑
  async checkIn(user_id: string | number, timezoneStr: string): Promise<StreakData | null> {
    const data = await this.getStreakData(user_id, timezoneStr);
    if (!data) return null;

    const reached = await this.getReachedMilestones(user_id);
    if (reached === null) return null;

    const maxStreak = Math.max(data.currentStreak, data.longestStreak);
    const newlyReached = MILESTONES.filter(m => maxStreak >= m && !reached.includes(m));
    if (newlyReached.length > 0) {
      const saved = await this.saveMilestones(user_id, newlyReached);
      if (!saved) return null;
    }
    return { ...data, milestonesReached: newlyReached };
  }
}
