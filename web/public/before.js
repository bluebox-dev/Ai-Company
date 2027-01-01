// Runs before dsh's own scripts. A teammate's desk opens its conversation by naming it as the current one; when the
// person comes back to their own page, they find the conversation they left there.
(() => {
  if (window.name.startsWith('dsh-desk')) return
  try {
    if (localStorage.getItem('dshp.desk') === null) return
    const own = localStorage.getItem('dshp.own-session')
    if (own) localStorage.setItem('dsh.sessions.current', own); else localStorage.removeItem('dsh.sessions.current')
    localStorage.removeItem('dshp.desk'); localStorage.removeItem('dshp.own-session')
  } catch { /* no storage: nothing to bring back */ }
})()
