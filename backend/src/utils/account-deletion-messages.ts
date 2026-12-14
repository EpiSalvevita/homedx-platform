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
