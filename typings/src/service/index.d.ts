// This file is created by egg-ts-helper@2.1.1
// Do not modify this file!!!!!!!!!
/* eslint-disable */

import 'egg';
type AnyClass = new (...args: any[]) => any;
type AnyFunc<T = any> = (...args: any[]) => T;
type CanExportFunc = AnyFunc<Promise<any>> | AnyFunc<IterableIterator<any>>;
type AutoInstanceType<T, U = T extends CanExportFunc ? T : T extends AnyFunc ? ReturnType<T> : T> = U extends AnyClass ? InstanceType<U> : U;
import ExportBill from '../../../src/service/bill';
import ExportBooks from '../../../src/service/books';
import ExportBudget from '../../../src/service/budget';
import ExportHabit from '../../../src/service/habit';
import ExportNote from '../../../src/service/note';
import ExportPunch from '../../../src/service/punch';
import ExportSync from '../../../src/service/sync';
import ExportType from '../../../src/service/type';
import ExportUser from '../../../src/service/user';

declare module 'egg' {
  interface IService {
    bill: AutoInstanceType<typeof ExportBill>;
    books: AutoInstanceType<typeof ExportBooks>;
    budget: AutoInstanceType<typeof ExportBudget>;
    habit: AutoInstanceType<typeof ExportHabit>;
    note: AutoInstanceType<typeof ExportNote>;
    punch: AutoInstanceType<typeof ExportPunch>;
    sync: AutoInstanceType<typeof ExportSync>;
    type: AutoInstanceType<typeof ExportType>;
    user: AutoInstanceType<typeof ExportUser>;
  }
}
