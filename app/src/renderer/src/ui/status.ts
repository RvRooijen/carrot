const element = document.getElementById('status')!

export function setStatus(text: string) {
  element.textContent = text
}
