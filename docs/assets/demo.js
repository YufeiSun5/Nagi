const demo = document.querySelector('[data-demo]')
const featureLinks = [...document.querySelectorAll('.feature-index a')]
const featurePanels = featureLinks.map(link => document.getElementById(link.hash.slice(1)))

function selectFeature(hash) {
  const selected = featureLinks.findIndex(link => link.hash === hash)
  if (selected < 0) return
  featurePanels.forEach((panel, index) => {
    panel.hidden = index !== selected
    if (index === selected) featureLinks[index].setAttribute('aria-current', 'true')
    else featureLinks[index].removeAttribute('aria-current')
  })
}

selectFeature(featureLinks.some(link => link.hash === location.hash) ? location.hash : featureLinks[0].hash)
featureLinks.forEach(link => link.addEventListener('click', event => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  event.preventDefault()
  selectFeature(link.hash)
  history.replaceState(null, '', link.hash)
}))
window.addEventListener('hashchange', () => selectFeature(location.hash))

const seats = [...demo.querySelectorAll('[data-seat]')]
const draft = demo.querySelector('textarea')
const ownership = demo.querySelector('.ownership')
const handoff = demo.querySelector('.handoff')
const feedback = demo.querySelector('.demo-feedback')
const sessions = seats.map(button => ({ note: button.dataset.note, human: false, returned: false }))
let selected = 0

function showSeat() {
  const session = sessions[selected]
  seats.forEach((button, i) => button.setAttribute('aria-pressed', String(i === selected)))
  demo.querySelector('h3').textContent = seats[selected].dataset.title
  draft.value = session.note
  draft.readOnly = !session.human
  ownership.textContent = session.human ? ownership.dataset.control : ownership.dataset.view
  handoff.textContent = session.human ? handoff.dataset.back : handoff.dataset.take
  feedback.textContent = session.returned && !session.human ? feedback.dataset.proof : feedback.dataset.default
}

seats.forEach((button, i) => button.addEventListener('click', () => {
  selected = i
  showSeat()
}))
draft.addEventListener('input', () => { sessions[selected].note = draft.value })
handoff.addEventListener('click', () => {
  const session = sessions[selected]
  session.human = !session.human
  session.returned = !session.human
  showSeat()
  if (session.human) draft.focus()
})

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
