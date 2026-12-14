import { escapeHtml } from './email-messages';

/** Account security events the user is told about by email (no secrets, no health data). */
export type SecurityNoticeKind =
  | 'MFA_ENROLLED'
  | 'MFA_RECOVERY_CODE_USED'
  | 'MFA_RECOVERY_CODES_REGENERATED'
  | 'MFA_LOCKED'
  | 'MFA_RESET';

const TEXTS: Record<SecurityNoticeKind, { de: [string, string]; en: [string, string] }> = {
  MFA_ENROLLED: {
    de: [
      'Zwei-Faktor-Anmeldung eingerichtet',
      'für Ihr homeDX-Konto wurde soeben die Zwei-Faktor-Anmeldung eingerichtet. Alle anderen Anmeldungen wurden beendet.',
    ],
    en: [
      'Two-factor sign-in set up',
      'two-factor sign-in was just set up for your homeDX account. All other sessions were signed out.',
    ],
  },
  MFA_RECOVERY_CODE_USED: {
    de: [
      'Wiederherstellungscode verwendet',
      'bei einer Anmeldung in Ihr homeDX-Konto wurde soeben ein Wiederherstellungscode verwendet. Jeder Code gilt nur einmal.',
    ],
    en: [
      'Recovery code used',
      'a recovery code was just used to sign in to your homeDX account. Each code works only once.',
    ],
  },
  MFA_RECOVERY_CODES_REGENERATED: {
    de: [
      'Neue Wiederherstellungscodes erzeugt',
      'für Ihr homeDX-Konto wurden soeben neue Wiederherstellungscodes erzeugt. Die bisherigen Codes sind ungültig.',
    ],
    en: [
      'New recovery codes created',
      'new recovery codes were just created for your homeDX account. The previous codes no longer work.',
    ],
  },
  MFA_LOCKED: {
    de: [
      'Zwei-Faktor-Anmeldung vorübergehend gesperrt',
      'nach mehreren falschen Codes wurde die Zwei-Faktor-Anmeldung für Ihr homeDX-Konto vorübergehend gesperrt. Das Passwort war dabei korrekt.',
    ],
    en: [
      'Two-factor sign-in temporarily locked',
      'after several wrong codes, two-factor sign-in for your homeDX account was temporarily locked. The password used was correct.',
    ],
  },
  MFA_RESET: {
    de: [
      'Zwei-Faktor-Anmeldung zurückgesetzt',
      'die Zwei-Faktor-Anmeldung für Ihr homeDX-Konto wurde durch den Support zurückgesetzt. Alle Anmeldungen wurden beendet.',
    ],
    en: [
      'Two-factor sign-in reset',
      'two-factor sign-in for your homeDX account was reset by support. All sessions were signed out.',
    ],
  },
};

const FOOTER = {
  de: 'Falls Sie das nicht waren, ändern Sie bitte sofort Ihr Passwort über „Passwort vergessen“ und wenden Sie sich an den Support.',
  en: 'If this was not you, please change your password right away via "Forgot password" and contact support.',
};

function pick(lang?: string): 'de' | 'en' {
  return lang?.toLowerCase().startsWith('en') ? 'en' : 'de';
}

export function securityNoticeSubject(kind: SecurityNoticeKind, lang?: string): string {
  return `homeDX: ${TEXTS[kind][pick(lang)][0]}`;
}

export function securityNoticeText(kind: SecurityNoticeKind, firstName: string, lang?: string): string {
  const l = pick(lang);
  const greeting = l === 'en' ? `Hello ${firstName},` : `Hallo ${firstName},`;
  return [greeting, '', TEXTS[kind][l][1], '', FOOTER[l], '', '— homeDX'].join('\n');
}

export function securityNoticeHtml(kind: SecurityNoticeKind, firstName: string, lang?: string): string {
  const l = pick(lang);
  const name = escapeHtml(firstName);
  const greeting = l === 'en' ? `Hello ${name},` : `Hallo ${name},`;
  return `<!DOCTYPE html>
<html lang="${l}">
<body style="margin:0;padding:24px;background:#f4f6f8;font-family:Arial,sans-serif;color:#1b2a4a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px;">
    <tr><td style="font-size:20px;font-weight:700;padding-bottom:16px;">homeDX</td></tr>
    <tr><td style="font-size:22px;font-weight:600;padding-bottom:12px;">${escapeHtml(TEXTS[kind][l][0])}</td></tr>
    <tr><td style="font-size:16px;line-height:1.5;padding-bottom:16px;">${greeting} ${escapeHtml(TEXTS[kind][l][1])}</td></tr>
    <tr><td style="font-size:14px;line-height:1.5;color:#5b6b82;">${escapeHtml(FOOTER[l])}</td></tr>
  </table>
</body>
</html>`;
}
