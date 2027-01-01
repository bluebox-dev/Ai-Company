import { useState } from 'react'
import { compact, fmt, get } from '../api'
import { Bars, Loading, Meter, useLoad } from '../ui/kit'

export function Usage() {
  const [days, setDays] = useState(30)
  const d = useLoad(() => get(`/admin/usage?days=${days}`), [days])
  const csv = () => {
    if (!d.data) return
    const rows = [['username', 'group', 'input_tokens', 'output_tokens', 'calls', 'month_tokens', 'quota'], ...d.data.byUser.map((u: any) => [u.username, u.group ?? '', u.input, u.output, u.calls, u.month, u.quota])]
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([rows.map((r) => r.join(',')).join('\n')], { type: 'text/csv' }))
    a.download = `usage-${days}d.csv`; a.click()
  }
  return (
    <div className="page wide">
      <div className="pageHead"><h2>Usage & quotas</h2>
        <div className="toolbar"><select className="input" aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option></select><button className="btn" onClick={csv}>Export CSV</button></div>
      </div>
      {!d.data ? <Loading error={d.error} /> : (() => {
        const t = d.data.daily.reduce((a: any, x: any) => ({ input: a.input + x.input, output: a.output + x.output, calls: a.calls + x.calls }), { input: 0, output: 0, calls: 0 })
        return (
          <>
            <div className="tiles">
              <div className="tile"><span className="k">Input tokens</span><span className="v">{compact(t.input)}</span></div>
              <div className="tile"><span className="k">Output tokens</span><span className="v">{compact(t.output)}</span></div>
              <div className="tile"><span className="k">Model calls</span><span className="v">{fmt(t.calls)}</span></div>
              <div className="tile"><span className="k">Users near quota</span><span className="v">{d.data.byUser.filter((u: any) => u.quota && u.month / u.quota >= 0.8).length}</span></div>
            </div>
            <section className="panelBox"><div className="sectionHead"><h3>Tokens per day</h3><span className="legend"><span><i style={{ background: 'var(--dsw-static-deepseek-450)' }} />input + output</span></span></div>
              <Bars label="Tokens per day" data={d.data.daily.map((x: any) => ({ key: x.day.slice(5), value: x.input + x.output, title: `${x.day}: ${fmt(x.input)} in, ${fmt(x.output)} out, ${x.calls} calls` }))} /></section>
            <div className="split">
              <section className="stack"><h3>By model</h3>
                <div className="tableBox"><table><thead><tr><th scope="col" style={{ width: '34%' }}>Model</th><th scope="col" className="num">Input</th><th scope="col" className="num">Output</th><th scope="col" className="num">Calls</th><th scope="col" className="num">Avg time</th><th scope="col" className="num">Errors</th></tr></thead>
                  <tbody>{d.data.byModel.map((m: any) => <tr key={m.model}><th scope="row" className="mono">{m.model}</th><td className="num">{compact(m.input)}</td><td className="num">{compact(m.output)}</td><td className="num">{fmt(m.calls)}</td><td className="num">{(m.avgMs / 1000).toFixed(1)} s</td><td className="num">{m.errors ? <span className="err">{m.errors}</span> : 0}</td></tr>)}</tbody></table></div>
              </section>
              <section className="stack"><h3>By user</h3>
                <div className="tableBox"><table><thead><tr><th scope="col" style={{ width: '32%' }}>User</th><th scope="col" className="num">Period</th><th scope="col" style={{ width: '38%' }}>This month vs quota</th></tr></thead>
                  <tbody>{d.data.byUser.slice(0, 50).map((u: any) => <tr key={u.userId}><th scope="row">{u.displayName}<span className="sub">{u.username} · {u.group ?? '—'}</span></th><td className="num">{compact(u.input + u.output)}</td><td>{compact(u.month)} / {compact(u.quota)}<div style={{ marginTop: 6 }}><Meter value={u.month} max={u.quota} /></div></td></tr>)}</tbody></table></div>
              </section>
            </div>
          </>
        )
      })()}
    </div>
  )
}
