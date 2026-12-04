import { monaco } from '../editor'
import type { ExtractMethodAnalysis, ExtractMethodOptions, ExtractMethodResult } from '../../../shared/protocol'

// Extract method, like Rider's: name, parameters in order, visibility, static, and a preview of the new method.

export interface ExtractMethodDialogOptions {
  analysis: ExtractMethodAnalysis
  preview: (options: ExtractMethodOptions) => Promise<ExtractMethodResult>
}

const visibilities = ['private', 'protected', 'internal', 'public']

export function showExtractMethodDialog({ analysis, preview }: ExtractMethodDialogOptions): Promise<ExtractMethodOptions | null> {
  return new Promise((resolve) => {
    const options: ExtractMethodOptions = {
      name: '',
      parameterOrder: analysis.parameters.map((p) => p.name),
      visibility: 'private',
      isStatic: analysis.mustBeStatic
    }
    const types = new Map(analysis.parameters.map((p) => [p.name, p.type]))

    const overlay = document.createElement('div')
    overlay.className = 'dialog-overlay'
    overlay.innerHTML = `
      <form class="dialog extract-method" autocomplete="off">
        <div class="dialog-title">Extract method</div>
        <label class="field-row"><span>Name</span><input name="name" spellcheck="false" /></label>
        <div class="field-row"><span>Returns</span><code class="return-type"></code></div>
        <div class="field-row top"><span>Parameters</span><div class="extract-parameters"></div></div>
        <label class="field-row"><span>Visibility</span>
          <select name="visibility">${visibilities.map((v) => `<option>${v}</option>`).join('')}</select>
        </label>
        <div class="field-row"><span></span><label class="check"><input type="checkbox" name="isStatic" /> Make static</label></div>
        <div class="preview-label">Preview</div>
        <pre class="preview"></pre>
        <div class="error"></div>
        <div class="buttons">
          <button type="submit" class="primary">Extract</button>
          <button type="button" class="cancel">Cancel</button>
        </div>
      </form>`

    const form = overlay.querySelector('form')!
    const nameInput = form.querySelector<HTMLInputElement>('[name=name]')!
    const visibility = form.querySelector<HTMLSelectElement>('[name=visibility]')!
    const isStatic = form.querySelector<HTMLInputElement>('[name=isStatic]')!
    const parameterList = form.querySelector<HTMLElement>('.extract-parameters')!
    const previewElement = form.querySelector<HTMLElement>('.preview')!
    const error = form.querySelector<HTMLElement>('.error')!

    form.querySelector('.return-type')!.textContent = analysis.returnType
    isStatic.checked = options.isStatic
    isStatic.disabled = analysis.mustBeStatic || !analysis.canBeStatic
    if (!analysis.canBeStatic) isStatic.parentElement!.title = 'It uses instance members'

    function renderParameters() {
      if (options.parameterOrder.length === 0) {
        parameterList.innerHTML = '<span class="none">None</span>'
        return
      }
      parameterList.replaceChildren(
        ...options.parameterOrder.map((name, index) => {
          const row = document.createElement('div')
          row.className = 'extract-parameter'
          row.innerHTML = `<code></code><button type="button" class="up">↑</button><button type="button" class="down">↓</button>`
          row.querySelector('code')!.textContent = `${types.get(name)} ${name}`
          const up = row.querySelector<HTMLButtonElement>('.up')!
          const down = row.querySelector<HTMLButtonElement>('.down')!
          up.disabled = index === 0
          down.disabled = index === options.parameterOrder.length - 1
          up.onclick = () => move(index, -1)
          down.onclick = () => move(index, 1)
          return row
        })
      )
    }

    function move(index: number, by: number) {
      const [name] = options.parameterOrder.splice(index, 1)
      options.parameterOrder.splice(index + by, 0, name)
      renderParameters()
      update()
    }

    let run = 0
    let timer: number | undefined
    function update() {
      options.name = nameInput.value.trim()
      options.visibility = visibility.value
      options.isStatic = isStatic.checked
      window.clearTimeout(timer)
      timer = window.setTimeout(async () => {
        const current = ++run
        const result = await preview({ ...options, parameterOrder: [...options.parameterOrder] })
        if (current !== run) return
        error.textContent = result.success ? '' : (result.message ?? '')
        if (result.methodText) previewElement.innerHTML = await monaco.editor.colorize(result.methodText, 'csharp', {})
      }, 80)
    }

    function close(result: ExtractMethodOptions | null) {
      window.clearTimeout(timer)
      overlay.remove()
      resolve(result)
    }

    form.onsubmit = (e) => {
      e.preventDefault()
      options.name = nameInput.value.trim()
      if (!/^@?[A-Za-z_][A-Za-z0-9_]*$/.test(options.name)) {
        error.textContent = 'Enter a valid method name'
        nameInput.focus()
        return
      }
      close({ ...options, parameterOrder: [...options.parameterOrder] })
    }
    form.querySelector<HTMLButtonElement>('.cancel')!.onclick = () => close(null)
    overlay.onkeydown = (e) => {
      if (e.key === 'Escape') close(null)
    }
    for (const element of [nameInput, visibility, isStatic]) element.addEventListener('input', update)

    document.body.append(overlay)
    renderParameters()
    update()
    nameInput.focus()
  })
}
