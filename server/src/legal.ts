import { getSettings } from './settings.ts'

/**
 * The rules and the privacy text people accept before they use the platform. An administrator can replace either in
 * Settings; these are used until then. `{site}` is the platform's name.
 */
export const TERMS = `These terms apply to {site}. Your organisation's full policies also apply; ask an administrator for them.

## What it is for

- Use your workspace for your organisation's work only, within its acceptable-use policy.
- Follow the law and respect the rights of others. Do not use it to harm, deceive or spy on anybody.
- AI can be wrong. Check results before you rely on them, and take responsibility for what you send, publish or decide with them.

## Your account

- Keep your password and authenticator private. Nobody else may use your account.
- Report suspected misuse to an administrator at once.
- Usage is limited by a monthly quota that your administrators set.

## What not to put in

- No passwords, keys or other secrets in chats, notes or files.
- No personal data of others unless your work needs it and your organisation allows it.

Administrators may suspend accounts that break these terms.`

export const PRIVACY = `This is a summary of how {site} handles your data. Your organisation's full policy governs; ask an administrator for it.

## Who can see what

- Your files, chats and settings live in your own isolated workspace. Other users cannot see them.
- **Administrators can read your chat history and files** to operate the service and to improve and train models. Every access is recorded with a reason in an audit log that cannot be edited.
- Messages you send to the AI pass through the model provider that your administrators chose. When a model can see pictures, screenshots of a teammate's computer go there too.

## Training

- Your sessions may be used to improve and train models. Keys, passwords and personal data are removed automatically before that.

## Your AI teammates

- Work that they do in the background is stored with your account: the request, the report, the list of changed files and the teammate's memory. Reports are kept for 180 days. Administrators see when a run happened and what it used; reading its content needs a recorded reason.
- Each of them has a computer of its own. Only you can watch its screen or take it over; administrators see that it is on and what it uses. Its browser keeps website sign-ins until you clear it or the teammate leaves.
- The list of what a teammate did on its computer is kept for 180 days. Passwords are removed from it, and text typed into pages is not recorded.

## Skills and pictures

- Administrators can read the skills you add. Skill searches go from this server to skills.sh and GitHub without your name or account.
- Pictures you upload for your teammates are stored on this server. Only you and administrators can open them.

## Your choices

- You can download your data or ask for it to be deleted from your Account page.`

/** What applies now, and the version people accept. */
export async function rules(): Promise<{ version: number; terms: string; privacy: string; custom: { terms: boolean; privacy: boolean } }> {
  const s = await getSettings(), fill = (t: string) => t.replaceAll('{site}', s.siteName)
  return { version: Math.max(1, s.termsVersion), terms: fill(s.termsText || TERMS), privacy: fill(s.privacyText || PRIVACY), custom: { terms: !!s.termsText, privacy: !!s.privacyText } }
}
