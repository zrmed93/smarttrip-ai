import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { DocumentsService, type UploadResult } from './documents.service.js';

const MAX_PDF_BYTES = 20 * 1024 * 1024; // matches gateway client_max_body_size 20m

@Controller('documents')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  /** POST /api/ai/documents/upload  (multipart/form-data, field "file") */
  @Post('upload')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_PDF_BYTES, files: 1 },
      fileFilter: (_req, file, cb) => {
        const isPdf = file.mimetype === 'application/pdf' || file.originalname.toLowerCase().endsWith('.pdf');
        cb(isPdf ? null : new BadRequestException('Only PDF files are accepted'), isPdf);
      },
    }),
  )
  upload(@UploadedFile() file: Express.Multer.File | undefined): Promise<UploadResult> {
    if (!file) throw new BadRequestException('Missing multipart field "file" (PDF)');
    // multer decodes the filename as latin1; restore UTF-8 names (e.g. accented French titles).
    const decoded = Buffer.from(file.originalname, 'latin1').toString('utf8');
    const filename = decoded.includes('�') ? file.originalname : decoded;
    return this.documents.ingestPdf(filename, file.buffer);
  }

  /** GET /api/ai/documents: uploaded policy files and their chunk counts. */
  @Get()
  list() {
    return this.documents.listDocuments();
  }
}
