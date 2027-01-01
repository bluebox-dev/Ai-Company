import { useEffect, useState } from 'react'
import { type Me } from '../api'
import { I } from './icons'
import { Tour, useTour, type Stop } from './Tour'

/** What each tour shows, and the element that tells that its page is ready. */
export const TOURS: Record<string, { when: string; stops: Stop[] }> = {
  team: { when: '.floor, .heroCard', stops: [
    { title: 'Meet your AI team', text: 'Each teammate has a role, a desk, a memory and a computer of its own. They work only for you. Here is a quick look around.' },
    { at: '.addMate', title: 'Add a teammate', text: 'Choose a ready-made role, or describe a job in your own words and create your own. You choose the name and the picture.' },
    { at: '.ways', title: 'Ways to work', text: 'Talk to the whole team in one chat, sit down with one teammate, hand over a job, or run a project with several of them.' },
    { at: '.deskCard', optional: true, title: 'Everybody has a desk', text: 'You see what each one is really doing. Click a desk to talk there and to watch its screen. The small buttons give it work or open its file.' },
    { at: '.viewSwitch', optional: true, title: 'Arrange your team', text: 'The team chart shows who does what and who reports to whom. Choose “Arrange” there to make your own departments.' },
    { at: '.sideList a[href$="/team"]', optional: true, title: 'When somebody needs you', text: 'A number appears here when a teammate waits for your answer. Nothing important happens without you.' },
    { at: '.sideList a[href="/"]', optional: true, title: 'Back to your chats', text: 'Your own conversations are always one click away.' },
  ] },
  desk: { when: '.desk .talk', stops: [
    { at: '.talk', title: 'Talk here', text: 'Say what you need, as you would to a colleague. The conversation goes on where you left it. “New” starts a fresh one.' },
    { at: '.pc .bezel', optional: true, title: 'Its own computer', text: 'This is a real computer in its own sandbox, with a browser and office apps. It starts when your teammate needs it, and you can watch.' },
    { at: '.controlBar .btn, .screenOff .btn', optional: true, title: 'Take over any time', text: 'While the computer is on, “Take over” gives you its mouse and keyboard, for example to sign in to a website. Your teammate waits until you hand it back.' },
    { at: '.pc .tabs', optional: true, title: 'What it did', text: 'Every page, click and command is listed. Under “Websites” you see which sites are open and can ask for another one.' },
    { at: '.deskHead .toolbar', title: 'Work and settings', text: 'Give it a job to do by itself, or open its file: schedule, memory, files and skills.' },
  ] },
  chat: { when: '.roomList', stops: [
    { title: 'Talk as with colleagues', text: 'This is a messenger for you and your AI team. Short questions, small jobs, ideas: just write. They answer, remember, and start working when you ask.' },
    { at: '.roomList .roomRow', title: 'The whole team', text: 'What you write here goes to the lead of your company. The lead answers, asks the right colleague, and everybody can read along. Write @name to ask one yourself.' },
    { at: '.roomList .roomRow + .roomRow', optional: true, title: 'One teammate', text: 'Each one has a chat of its own. It is the same conversation as at its desk.' },
    { at: '.room header .btn.primary', optional: true, title: 'Call', text: 'Talk instead of typing. It listens, answers aloud, and listens again until you hang up.' },
    { at: '.roomMore', optional: true, title: 'Grow the company', text: 'Set up a ready-made company, or add one teammate at a time.' },
  ] },
  projects: { when: '.pageHead', stops: [
    { title: 'Projects', text: 'Use a project when a goal needs several roles. One teammate leads: it writes the plan, hands out the steps and checks every result.' },
    { at: '.pageHead .btn, .heroCard .btn', optional: true, title: 'Start with the result', text: 'Describe what should exist at the end and choose who works on it. You see the plan and approve it before anything starts.' },
  ] },
  admin: { when: '.tiles, .tile', stops: [
    { title: 'The admin console', text: 'You run the platform from here: people, AI roles, models and rules. Everything you change is written to the audit log.' },
    { at: 'a[href$="/admin/users"]', optional: true, title: 'Add people', text: 'Create an account and send the person a link. They choose their own password, set up two-step verification and accept the rules.' },
    { at: 'a[href$="/admin/groups"]', optional: true, title: 'Decide what they may do', text: 'A group sets the models, tools, tokens and limits of its members.' },
    { at: 'a[href$="/admin/workforce"]', optional: true, title: 'Prepare AI roles', text: 'Write the roles that people can add to their own team, with instructions, skills and a picture.' },
    { at: 'a[href$="/admin/computers"]', optional: true, title: 'Computers and websites', text: 'See which teammate computers are on, set limits, and decide which websites they may open.' },
    { at: 'a[href$="/admin/models"]', optional: true, title: 'Models', text: 'Connect a provider, choose the models people can use and test the connection.' },
    { at: 'a[href$="/_platform/workspace"]', optional: true, title: 'Your own workspace', text: 'Open the same pages your users see, with your own chats and AI team. You do not sign in again.' },
  ] },
}

/** Shows a page's tour on the first visit, and a button to see it again. */
export function Guide({ me, name }: { me: Me; name: string }) {
  const def = TOURS[name]!
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let n = 0
    const t = setInterval(() => { if (document.querySelector(def.when) && !document.querySelector('[role="dialog"]')) { setReady(true); clearInterval(t) } else if (++n > 80) clearInterval(t) }, 250)
    return () => clearInterval(t)
  }, [def])
  const t = useTour(me, name, ready)
  return <><button type="button" className="row" onClick={t.start}><I.help />Show me around</button>{t.on && <Tour stops={def.stops} onEnd={t.end} />}</>
}
