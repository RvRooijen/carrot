import { monaco } from '../editor'
import { withProgress } from './progress'
import type { MethodPreview, MethodSpec, ParameterSpec } from '../../../shared/protocol'

export interface MethodDialogOptions {
  typeName: string
  typeNames: string[]
  // One flag per type, same order; true when the type exists at the cursor.
  validateTypes: (types: string[]) => Promise<boolean[]>
  preview: (spec: MethodSpec) => Promise<MethodPreview>
  cancelPreview: () => void
}

export interface MethodDialogResult {
  spec: MethodSpec
  // The body shown in the preview, when there was one for this signature.
  body?: string
}

// How long the signature has to stay the same before Claude is asked for a preview.
const previewDelay = 700

const visibilities = ['private', 'protected', 'internal', 'public']

// Resolves with the method to generate, or null when cancelled.
export function showMethodDialog(options: MethodDialogOptions): Promise<MethodDialogResult | null> {
  return new Promise((resolve) => {
    const spec: MethodSpec = { name: '', returnType: 'void', parameters: [], visibility: 'private', isStatic: false, isAsync: false }

    const overlay = document.createElement('div')
    overlay.className = 'dialog-overlay'
    overlay.innerHTML = `
      <form class="dialog" autocomplete="off">
        <div class="dialog-title">Generate Method in ${escape(options.typeName)}</div>
        <label class="row"><span>Name:</span><input name="name" spellcheck="false" /></label>
        <label class="row"><span>Return type:</span><input name="returnType" list="dialog-types" spellcheck="false" /></label>
        <div class="row top"><span>Parameters:</span>
          <div class="parameters">
            <div class="parameter-list"></div>
            <button type="button" class="add-parameter">Add parameter</button>
          </div>
        </div>
        <label class="row"><span>Visibility:</span>
          <select name="visibility">${visibilities.map((v) => `<option>${v}</option>`).join('')}</select>
        </label>
        <div class="row"><span></span>
          <label class="check"><input type="checkbox" name="isStatic" /> Make static</label>
          <label class="check"><input type="checkbox" name="isAsync" /> Make async</label>
        </div>
        <div class="preview-label">Preview:</div>
        <pre class="preview"></pre>
        <div class="error"></div>
        <div class="buttons">
          <button type="submit" class="primary">Next</button>
          <button type="button" class="cancel">Cancel</button>
        </div>
        <datalist id="dialog-types">${options.typeNames.map((t) => `<option value="${escape(t)}"></option>`).join('')}</datalist>
      </form>`

    const form = overlay.querySelector('form')!
    const nameInput = form.querySelector<HTMLInputElement>('[name=name]')!
    const returnInput = form.querySelector<HTMLInputElement>('[name=returnType]')!
    const visibility = form.querySelector<HTMLSelectElement>('[name=visibility]')!
    const isStatic = form.querySelector<HTMLInputElement>('[name=isStatic]')!
    const isAsync = form.querySelector<HTMLInputElement>('[name=isAsync]')!
    const list = form.querySelector<HTMLElement>('.parameter-list')!
    const preview = form.querySelector<HTMLElement>('.preview')!
    const error = form.querySelector<HTMLElement>('.error')!

    returnInput.value = spec.returnType
    visibility.value = spec.visibility

    let typeInputs: HTMLInputElement[] = []
    let typesValid = true

    function renderParameters() {
      list.replaceChildren()
      spec.parameters.forEach((parameter, index) => {
        const row = document.createElement('div')
        row.className = 'parameter'

        const type = input(parameter.type, 'type', (v) => (parameter.type = v))
        type.setAttribute('list', 'dialog-types')
        const name = input(parameter.name, 'name', (v) => (parameter.name = v))

        row.append(
          type,
          name,
          button('↑', index > 0, () => move(index, -1)),
          button('↓', index < spec.parameters.length - 1, () => move(index, 1)),
          button('✕', true, () => {
            spec.parameters.splice(index, 1)
            renderParameters()
            update()
          })
        )
        list.append(row)
      })
    }

    function move(index: number, by: number) {
      const [parameter] = spec.parameters.splice(index, 1)
      spec.parameters.splice(index + by, 0, parameter)
      renderParameters()
      update()
    }

    function input(value: string, placeholder: string, set: (value: string) => void) {
      const element = document.createElement('input')
      element.value = value
      element.placeholder = placeholder
      element.spellcheck = false
      element.oninput = () => {
        set(element.value.trim())
        update()
      }
      return element
    }

    function button(text: string, enabled: boolean, onClick: () => void) {
      const element = document.createElement('button')
      element.type = 'button'
      element.textContent = text
      element.disabled = !enabled
      element.onclick = onClick
      return element
    }

    let validateTimer: number | undefined
    let validation = 0

    async function update() {
      spec.name = nameInput.value.trim()
      spec.returnType = returnInput.value.trim()
      spec.visibility = visibility.value
      spec.isStatic = isStatic.checked
      spec.isAsync = isAsync.checked

      renderPreview()

      typeInputs = [returnInput, ...list.querySelectorAll<HTMLInputElement>('.parameter input[list]')]
      window.clearTimeout(validateTimer)
      validateTimer = window.setTimeout(validate, 150)
    }

    async function validate() {
      const run = ++validation
      const inputs = typeInputs
      const result = await options.validateTypes(inputs.map((i) => i.value.trim()))
      if (run !== validation) return

      inputs.forEach((i, index) => i.classList.toggle('invalid', !result[index]))
      typesValid = result.every(Boolean)
      error.textContent = typesValid ? '' : 'Unknown type'
      schedulePreview()
    }

    // The preview belongs to one signature; any change makes it stale.
    let running: { key: string; promise: Promise<MethodPreview> } | null = null
    let done: { key: string; result: MethodPreview } | null = null
    let previewTimer: number | undefined

    function schedulePreview() {
      const key = signature(spec)
      window.clearTimeout(previewTimer)
      if (!typesValid || check(spec) || running?.key === key || done?.key === key) return

      previewTimer = window.setTimeout(() => startPreview(key), previewDelay)
    }

    async function startPreview(key: string) {
      const promise = withProgress(`Writing ${spec.name}`, () => options.preview(structuredClone(spec)))
      running = { key, promise }
      renderPreview()

      const result = await promise
      if (running?.key !== key) return

      running = null
      done = { key, result }
      renderPreview()
    }

    let renderRun = 0
    async function renderPreview() {
      const run = ++renderRun
      const key = signature(spec)
      const text =
        done?.key === key && done.result.method
          ? done.result.method
          : `${key}\n{\n    // ${done?.key === key ? done.result.message : running?.key === key ? 'Claude is writing...' : ''}\n}`

      const html = await monaco.editor.colorize(text, 'csharp', {})
      if (run === renderRun) preview.innerHTML = html
    }

    function close(result: MethodDialogResult | null) {
      window.clearTimeout(previewTimer)
      if (running) options.cancelPreview()
      overlay.remove()
      resolve(result)
    }

    form.querySelector<HTMLButtonElement>('.add-parameter')!.onclick = () => {
      spec.parameters.push({ type: '', name: '' })
      renderParameters()
      update()
      list.querySelector<HTMLInputElement>('.parameter:last-child input')?.focus()
    }

    form.querySelector<HTMLButtonElement>('.cancel')!.onclick = () => close(null)

    form.onsubmit = async (e) => {
      e.preventDefault()
      await update()
      window.clearTimeout(validateTimer)
      await validate()

      const problem = check(spec) ?? (typesValid ? null : 'Unknown type')
      if (problem) {
        error.textContent = problem
        return
      }

      // Accept the preview; when it is still being written for this signature, wait for it instead of asking twice.
      const key = signature(spec)
      if (done?.key !== key && running?.key === key) {
        const awaited = running
        error.textContent = ''
        await awaited.promise
        if (signature(spec) !== key) return
      }

      const body = done?.key === key && done.result.success ? done.result.body ?? undefined : undefined
      running = null
      close({ spec: structuredClone(spec), body })
    }

    overlay.onkeydown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close(null)
      }
    }

    for (const element of [nameInput, returnInput, visibility, isStatic, isAsync]) {
      element.addEventListener('input', update)
    }

    document.body.append(overlay)
    renderParameters()
    update()
    nameInput.focus()
  })
}

function signature(spec: MethodSpec) {
  const modifiers = [spec.visibility, spec.isStatic && 'static', spec.isAsync && 'async'].filter(Boolean).join(' ')
  const parameters = spec.parameters.map((p: ParameterSpec) => `${p.type || '?'} ${p.name || '?'}`).join(', ')
  return `${modifiers} ${spec.returnType || '?'} ${spec.name || '?'}(${parameters})`
}

function check(spec: MethodSpec) {
  const identifier = /^@?[A-Za-z_][A-Za-z0-9_]*$/
  if (!identifier.test(spec.name)) return 'Enter a valid method name'
  if (spec.parameters.some((p) => !identifier.test(p.name))) return 'Every parameter needs a valid name'
  if (new Set(spec.parameters.map((p) => p.name)).size !== spec.parameters.length) return 'Parameter names must be unique'
  return null
}

function escape(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
