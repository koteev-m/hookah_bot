const russianPlural = new Intl.PluralRules('ru')

export function guestCount(count: number): string {
  const form = russianPlural.select(count)
  return `${count} ${form === 'one' ? 'гость' : form === 'few' ? 'гостя' : 'гостей'}`
}
