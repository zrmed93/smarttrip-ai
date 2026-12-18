import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UnsupportedMediaTypeException,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { DocumentsService, type UploadResult } from './documents.service.js';
import { UploadKeyGuard } from './upload-key.guard.js';
import { hasPdfMagicBytes, MAX_PDF_BYTES, sanitizeFilename } from './upload-validation.js';

@Controller('documents')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  /**
   * POST /api/ai/documents/upload  (multipart/form-data, field "file")
   * Security: optional upload key (UploadKeyGuard), 5 MB limit (413 above it), one file only, and
   * the bytes must start with the %PDF- signature: a renamed .exe or HTML file is rejected (415).
   */
  @Post('upload')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(UploadKeyGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_PDF_BYTES, files: 1, fields: 0 },
      fileFilter: (_req, file, cb) => {
        const isPdf = file.mimetype === 'application/pdf' || file.originalname.toLowerCase().endsWith('.pdf');
        cb(isPdf ? null : new UnsupportedMediaTypeException('Only PDF files are accepted'), isPdf);
      },
    }),
  )
  upload(@UploadedFile() file: Express.Multer.File | undefined): Promise<UploadResult> {
    if (!file) throw new BadRequestException('Missing multipart field "file" (PDF)');
    // The declared type and extension are client-controlled: check the real content.
    if (!hasPdfMagicBytes(file.buffer)) {
      throw new UnsupportedMediaTypeException('The file is not a valid PDF (missing %PDF- signature)');
    }
    // multer decodes the filename as latin1; restore UTF-8 names (e.g. accented French titles).
    const decoded = Buffer.from(file.originalname, 'latin1').toString('utf8');
    const filename = sanitizeFilename(decoded.includes('�') ? file.originalname : decoded);
    return this.documents.ingestPdf(filename, file.buffer);
  }

  /** GET /api/ai/documents: uploaded policy files and their chunk counts. */
  @Get()
  list() {
    return this.documents.listDocuments();
  }
}
