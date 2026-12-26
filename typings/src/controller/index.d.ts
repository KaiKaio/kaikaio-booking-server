// This file is created by egg-ts-helper@2.1.1
// Do not modify this file!!!!!!!!!
/* eslint-disable */

import 'egg';
import ExportBackup from '../../../src/controller/backup';
import ExportBill from '../../../src/controller/bill';
import ExportBooks from '../../../src/controller/books';
import ExportBudget from '../../../src/controller/budget';
import ExportHabit from '../../../src/controller/habit';
import ExportNote from '../../../src/controller/note';
import ExportPunch from '../../../src/controller/punch';
import ExportSync from '../../../src/controller/sync';
import ExportType from '../../../src/controller/type';
import ExportUpload from '../../../src/controller/upload';
import ExportUser from '../../../src/controller/user';

declare module 'egg' {
  interface IController {
    backup: ExportBackup;
    bill: ExportBill;
    books: ExportBooks;
    budget: ExportBudget;
    habit: ExportHabit;
    note: ExportNote;
    punch: ExportPunch;
    sync: ExportSync;
    type: ExportType;
    upload: ExportUpload;
    user: ExportUser;
  }
}
