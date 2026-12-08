// Play the real recording once when it becomes visible. Native controls remain available.
const film = document.querySelector('.film video')
if (!matchMedia('(prefers-reduced-motion: reduce)').matches && 'IntersectionObserver' in window) {
  const observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) {
      observer.disconnect()
      film.play().catch(() => {})
    }
  }, { threshold: 0.5 })
  observer.observe(film)
}
