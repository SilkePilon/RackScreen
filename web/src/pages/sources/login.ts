// What the logins of Spotify and Bambu Lab answer, in words for people. The
// texts come from crates/web/src/spotify.rs, bambu.rs and the crates below them.

export interface Refusal {
  text: string
  /** The login is over: it starts again, with a new link or with the password. */
  over: boolean
}

type Rule = [says: RegExp, text: string, over?: true]

const BAMBU: Rule[] = [
  [/that code is not right/, "That code is not right. Check it and try again."],
  [/that code expired/, "That code was too old. A new one is on its way to your email."],
  [/too many wrong codes/, "Too many wrong codes. Log in with your password again.", true],
  [/log in with the password first/, "The login took too long. Log in with your password again.", true],
  [
    /blocked the login/,
    "Bambu Lab blocks logins from this network at the moment. Try again in a few minutes.",
  ],
  [/uses an authenticator/, "This account has an authenticator app. Take the code from there."],
  [/enter the code/, "Fill in the code."],
  [/enter the email/, "Fill in your email address and your password."],
  [
    /incorrect account|incorrect password|password.*(wrong|incorrect)|account.*(wrong|not exist)/i,
    "The email address or the password is not right.",
  ],
]

const SPOTIFY: Rule[] = [
  [/start the login first/, "This login is too old. Use the new code or link.", true],
  [
    /belongs to another login/,
    "This address is from an earlier login. Log in again with the new link.",
    true,
  ],
  [
    /not the address from the browser/,
    "This is not the address from the browser. It starts with http://127.0.0.1:8888/callback.",
  ],
  [/has no code/, "This address has no login code in it. Copy all of it, up to the end."],
  [/access_denied/, "Spotify did not get permission. Log in again and choose Agree.", true],
  [
    /refused the code: .*(invalid_grant|expired|revoked)/i,
    "This login was used or is too old. Log in again.",
    true,
  ],
  [/invalid_client/, "Spotify does not know this client ID. Check it in step 1."],
]

const sentence = (text: string) => {
  const s = text.trim()
  return s.charAt(0).toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? "" : ".")
}

const refusal = (rules: Rule[], message: string): Refusal => {
  const rule = rules.find(([says]) => says.test(message))
  return rule ? { text: rule[1], over: rule[2] ?? false } : { text: sentence(message), over: false }
}

export const bambuRefusal = (message: string) => refusal(BAMBU, message)
export const spotifyRefusal = (message: string) => refusal(SPOTIFY, message)

/** What a pasted address has wrong, before it goes to the Pi; null when it looks right. */
export function pastedProblem(raw: string): string | null {
  const text = raw.trim()
  if (text === "") return "Paste the address first."
  if (/accounts\.spotify\.com/.test(text))
    return "This is the address before you log in. Log in, choose Agree, and copy the address after that."
  return null
}

/** `12345 6` and `123-456` are what people copy. */
export const codeIn = (raw: string) => raw.replace(/[\s-]/g, "")

export const daysLeft = (expires: number, now: number) => Math.max(0, Math.floor((expires - now) / 86_400))
