import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import {
  getFrontendUrl,
  getSmtpConfig,
  isFrontendUrlConfigured,
  isProductionEnv,
  shouldLogMailLinks,
} from '../config/env.config';
import {
  passwordResetEmailHtml,
  passwordResetEmailSubject,
  passwordResetEmailText,
  verificationEmailHtml,
  verificationEmailSubject,
  verificationEmailText,
} from '../utils/email-messages';
import {
  SecurityNoticeKind,
  securityNoticeHtml,
  securityNoticeSubject,
  securityNoticeText,
} from '../utils/security-email-messages';

@Injectable()
export class EmailService implements OnModuleInit {
  private readonly logger = new Logger(EmailService.name);
  private readonly transporter: Transporter | null;

  constructor() {
    const smtp = getSmtpConfig();
    this.transporter = smtp
      ? nodemailer.createTransport({
          host: smtp.host,
          port: smtp.port,
          secure: smtp.secure,
          // Bounded waits so a hanging SMTP server cannot pile up requests.
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
          socketTimeout: 20_000,
          auth: {
            user: smtp.user,
            pass: smtp.pass,
          },
        })
      : null;
  }

  onModuleInit(): void {
    if (!this.transporter) {
      const hint =
        'SMTP is not configured (set SMTP_HOST, SMTP_USER, SMTP_PASS). Transactional emails will not be sent.';
      if (isProductionEnv()) {
        this.logger.error(hint);
      } else {
        this.logger.warn(
          shouldLogMailLinks()
            ? `${hint} Links will be logged (MAIL_LOG_LINKS=true).`
            : `${hint} Set MAIL_LOG_LINKS=true in development to log links locally.`,
        );
      }
    }

    if (isProductionEnv() && !isFrontendUrlConfigured()) {
      this.logger.error(
        'FRONTEND_URL or WEB_APP_URL is not set; email links will point at localhost and will not work for customers.',
      );
    }
  }

  isConfigured(): boolean {
    return this.transporter != null;
  }

  async sendVerificationEmail(params: {
    to: string;
    firstName: string;
    token: string;
    lang?: string;
  }): Promise<boolean> {
    const verifyUrl = `${getFrontendUrl()}/verify-email?token=${encodeURIComponent(params.token)}`;
    return this.dispatch({
      to: params.to,
      subject: verificationEmailSubject(params.lang),
      text: verificationEmailText({
        firstName: params.firstName,
        verifyUrl,
        lang: params.lang,
      }),
      html: verificationEmailHtml({
        firstName: params.firstName,
        verifyUrl,
        lang: params.lang,
      }),
      devLogLabel: 'Email verification link',
      devLogUrl: verifyUrl,
    });
  }

  async sendPasswordResetEmail(params: {
    to: string;
    firstName: string;
    token: string;
    lang?: string;
  }): Promise<boolean> {
    const resetUrl = `${getFrontendUrl()}/reset-password?token=${encodeURIComponent(params.token)}`;
    return this.dispatch({
      to: params.to,
      subject: passwordResetEmailSubject(params.lang),
      text: passwordResetEmailText({
        firstName: params.firstName,
        resetUrl,
        lang: params.lang,
      }),
      html: passwordResetEmailHtml({
        firstName: params.firstName,
        resetUrl,
        lang: params.lang,
      }),
      devLogLabel: 'Password reset link',
      devLogUrl: resetUrl,
    });
  }

  /** Account security notice (MFA enrolled, recovery code used, lock, reset). No secrets. */
  async sendSecurityNotice(params: {
    to: string;
    firstName: string;
    kind: SecurityNoticeKind;
    lang?: string;
  }): Promise<boolean> {
    return this.dispatch({
      to: params.to,
      subject: securityNoticeSubject(params.kind, params.lang),
      text: securityNoticeText(params.kind, params.firstName, params.lang),
      html: securityNoticeHtml(params.kind, params.firstName, params.lang),
      devLogLabel: `Security notice ${params.kind}`,
      devLogUrl: '-',
    });
  }

  private async dispatch(params: {
    to: string;
    subject: string;
    text: string;
    html: string;
    devLogLabel: string;
    devLogUrl: string;
  }): Promise<boolean> {
    // Links carry single-use secrets: only log them on explicit opt-in in
    // development/test (MAIL_LOG_LINKS=true), never recipient or token otherwise.
    if (shouldLogMailLinks()) {
      this.logger.log(`[dev] ${params.devLogLabel} for ${params.to}: ${params.devLogUrl}`);
    }

    if (!this.transporter) {
      return false;
    }

    const smtp = getSmtpConfig();
    try {
      await this.transporter.sendMail({
        from: smtp?.from,
        // Object form: nodemailer uses the address verbatim instead of parsing
        // the string as an address list (defense in depth next to IsSafeEmail).
        to: { name: '', address: params.to },
        subject: params.subject,
        text: params.text,
        html: params.html,
      });
      this.logger.log(`Sent transactional email (${params.devLogLabel})`);
      return true;
    } catch (error) {
      // SMTP error text can echo addresses or server details: in production
      // log only the error code/class.
      const code =
        (error as { code?: string })?.code ?? (error instanceof Error ? error.name : 'unknown');
      const nodeEnv = process.env.NODE_ENV;
      if (nodeEnv === 'development' || nodeEnv === 'test') {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Failed to send "${params.subject}" (${code}): ${message}`);
      } else {
        // Production, staging or unset NODE_ENV: code/class only.
        this.logger.error(`Failed to send transactional email (${params.devLogLabel}): ${code}`);
      }
      return false;
    }
  }
}
