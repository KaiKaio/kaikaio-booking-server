// This file is created by egg-ts-helper@2.1.1
// Do not modify this file!!!!!!!!!
/* eslint-disable */

import 'egg';
import ExportApiLogger from '../../../src/middleware/apiLogger';
import ExportJwtErr from '../../../src/middleware/jwtErr';
import ExportPunchGuard from '../../../src/middleware/punchGuard';
import ExportRateLimit from '../../../src/middleware/rateLimit';
import ExportSwagger from '../../../src/middleware/swagger';
import ExportUploadRateLimit from '../../../src/middleware/uploadRateLimit';

declare module 'egg' {
  interface IMiddleware {
    apiLogger: typeof ExportApiLogger;
    jwtErr: typeof ExportJwtErr;
    punchGuard: typeof ExportPunchGuard;
    rateLimit: typeof ExportRateLimit;
    swagger: typeof ExportSwagger;
    uploadRateLimit: typeof ExportUploadRateLimit;
  }
}
