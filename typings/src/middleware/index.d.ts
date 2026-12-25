// This file is created by egg-ts-helper@2.1.1
// Do not modify this file!!!!!!!!!
/* eslint-disable */

import 'egg';
import ExportApiLogger from '../../../src/middleware/apiLogger';
import ExportJwtErr from '../../../src/middleware/jwtErr';
import ExportPunchGuard from '../../../src/middleware/punchGuard';
import ExportSwagger from '../../../src/middleware/swagger';
import ExportUploadRateLimit from '../../../src/middleware/uploadRateLimit';

declare module 'egg' {
  interface IMiddleware {
    apiLogger: typeof ExportApiLogger;
    jwtErr: typeof ExportJwtErr;
    punchGuard: typeof ExportPunchGuard;
    swagger: typeof ExportSwagger;
    uploadRateLimit: typeof ExportUploadRateLimit;
  }
}
