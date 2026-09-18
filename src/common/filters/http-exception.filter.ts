import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    let status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const exceptionResponse =
      exception instanceof HttpException ? exception.getResponse() : null;

    let message = 'Une erreur interne est survenue sur le serveur';
    let errors: any = null;

    // Log unhandled exceptions
    if (!(exception instanceof HttpException)) {
      console.error('[HttpExceptionFilter] Unhandled Exception:', exception);
      const err = exception as any;
      if (err?.type === 'entity.too.large' || err?.status === 413) {
        status = HttpStatus.PAYLOAD_TOO_LARGE;
        message = "L'image ou le contenu envoyé est trop volumineux (limite max 10 Mo).";
      } else if (err?.message && process.env.NODE_ENV !== 'production') {
        message = err.message;
      }
    }

    if (typeof exceptionResponse === 'object' && exceptionResponse !== null) {
      const resp = exceptionResponse as any;
      message = resp.message || message;
      errors = resp.errors || (Array.isArray(resp.message) ? resp.message : null);
      if (Array.isArray(resp.message)) {
        message = resp.message[0];
      }
    } else if (typeof exceptionResponse === 'string') {
      message = exceptionResponse;
    }

    response.status(status).json({
      success: false,
      statusCode: status,
      message,
      errors,
      timestamp: new Date().toISOString(),
    });
  }
}
