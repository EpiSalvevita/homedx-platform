const isEn = (lang?: string) => Boolean(lang?.toLowerCase().startsWith('en'));

export function accountDeletionWrongPasswordMessage(lang?: string): string {
  return isEn(lang)
    ? 'The password is incorrect. Your account was not deleted.'
    : 'Das Passwort ist falsch. Ihr Konto wurde nicht gelöscht.';
}

export function accountDeletionDoctorAppointmentsMessage(lang?: string): string {
  return isEn(lang)
    ? 'Your account has upcoming appointments and cannot be deleted in the app. Please contact support.'
    : 'Ihr Konto hat bevorstehende Termine und kann nicht in der App gelöscht werden. Bitte wenden Sie sich an den Support.';
}

export function accountDeletionAlreadyDeletedMessage(lang?: string): string {
  return isEn(lang) ? 'This account has already been deleted.' : 'Dieses Konto wurde bereits gelöscht.';
}

export function accountDeletionLockedMessage(lang?: string): string {
  return isEn(lang)
    ? 'Too many failed attempts. Account deletion is blocked for 24 hours. Please try again later or contact support.'
    : 'Zu viele fehlgeschlagene Versuche. Die Kontolöschung ist für 24 Stunden gesperrt. Bitte versuchen Sie es später erneut oder wenden Sie sich an den Support.';
}
