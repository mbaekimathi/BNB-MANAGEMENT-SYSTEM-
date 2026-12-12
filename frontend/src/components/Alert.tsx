import { Flash } from './hr/ui'

/** Sign-in feedback — surfaces as the same floating toast the rest of the app
 *  uses: it pops in over the page and closes itself after a few seconds. */
export function Alert({ message, tone = 'error' }: { message?: string; tone?: 'error' | 'success' }) {
  return <Flash message={message ?? ''} tone={tone === 'error' ? 'red' : 'green'} />
}
