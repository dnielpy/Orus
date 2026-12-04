/** Marks games installed through Steam, in the same place and size as the Switch badge. */
export function SteamBadge({ className = 'h-7 w-7' }: { className?: string }) {
  return (
    <span
      title="Steam"
      aria-label="Steam"
      className={`flex items-center justify-center rounded-md bg-gradient-to-br from-[#1b2838] to-[#2a475e] shadow-[0_2px_8px_rgba(0,0,0,0.45)] ring-1 ring-white/10 ${className}`}
    >
      <svg viewBox="0 0 24 24" className="h-[70%] w-[70%] text-white" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden>
        <circle cx="15.5" cy="8.5" r="4" />
        <circle cx="15.5" cy="8.5" r="1.4" fill="currentColor" stroke="none" />
        <path d="M12.4 11.2 8.6 15" />
        <circle cx="7.2" cy="16.4" r="2.6" />
        <path d="M2.5 13.2l2.6 1.1" />
      </svg>
    </span>
  )
}
