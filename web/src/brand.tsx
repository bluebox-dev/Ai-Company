import { FISH_PATH, WORDMARK_SVG_BODY } from './brand-art'

export function Fish({ size = 24 }: { size?: number }) {
  return <svg width={size} height={(size * 17.04) / 23.16} viewBox="0 0 23.16 17.04" fill="none" aria-hidden="true"><path d={FISH_PATH} fill="currentColor" /></svg>
}
/** The dsh wordmark ("deepseek" + HARNESS badge), without the leading whale. */
export function Wordmark({ height = 24 }: { height?: number }) {
  return <svg width={(height * 156) / 24} height={height} viewBox="26 0 156 24" fill="none" role="img" aria-label="DeepSeek Harness" dangerouslySetInnerHTML={{ __html: WORDMARK_SVG_BODY }} />
}
