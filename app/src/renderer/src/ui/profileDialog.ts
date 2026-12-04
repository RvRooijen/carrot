import { editorDefaults, monaco } from '../editor'
import { withProgress } from './progress'
import { rpc } from '../rpc'
import type { RunOption, RunProfile, WorkspaceInfo } from '../../../shared/protocol'

// Edit the run profiles of a solution. Claude first looks at the chosen projects and offers the choices it found,
// filled in with what it recommends; with the choices made, it writes the steps.

export interface ProfileDialogOptions {
  workspace: WorkspaceInfo
  // A copy; the dialog changes it.
  profile: RunProfile
  isNew: boolean
  // Names of the other profiles, which this one may not take.
  otherNames: string[]
}

export type ProfileDialogResult = { action: 'save'; profile: RunProfile } | { action: 'delete' }

export function showProfileDialog(options: ProfileDialogOptions): Promise<ProfileDialogResult | null> {
  return new Promise((resolve) => {
    const { workspace, profile } = options
    const solutionDirectory = workspace.path.replace(/[\\/][^\\/]+$/, '')
    const runnable = workspace.projects.filter((p) => p.runnable)
    if (!Array.isArray(profile.options)) profile.options = []

    // Only while the dialog is open: what the analysis said, and its session for the configure call.
    let analysis: { summary: string; sessionId: string | null; projects: string } | null = null

    const overlay = document.createElement('div')
    overlay.className = 'dialog-overlay'
    // It grows as it goes: projects and Analyze first, then the options and Configure, then the steps and Save.
    overlay.innerHTML = `
      <div class="dialog profiles">
        <div class="dialog-title">${options.isNew ? 'New run profile' : 'Edit run profile'}</div>
        <div class="profile-editor">
          <section class="profile-section">
            <label class="field-row"><span>Name</span><input name="name" spellcheck="false" /></label>
            <div class="field-row top"><span>Projects</span><div class="projects"></div></div>
          </section>
          <section class="profile-section analyze-section">
            <button type="button" class="analyze big primary">Analyze project</button>
          </section>
          <section class="profile-section options-section">
            <div class="section-title">Options <button type="button" class="analyze-again link">Analyze again</button></div>
            <div class="summary"></div>
            <div class="run-options"></div>
            <div class="section-actions"><button type="button" class="configure big primary">Configure steps</button></div>
          </section>
          <section class="profile-section steps-section">
            <div class="section-title">Steps</div>
            <ul class="notes"></ul>
            <div class="steps-editor"></div>
          </section>
          <div class="error"></div>
        </div>
        <div class="buttons">
          ${options.isNew ? '' : '<button type="button" class="delete-profile">Delete</button>'}
          <span class="claude-status"></span>
          <span class="spacer"></span>
          <button type="button" class="save primary">Save</button>
          <button type="button" class="cancel">Cancel</button>
        </div>
      </div>`

    const $ = <T extends HTMLElement>(selector: string) => overlay.querySelector<T>(selector)!
    const nameInput = $<HTMLInputElement>('[name=name]')
    const projectList = $('.projects')
    const summary = $('.summary')
    const optionList = $('.run-options')
    const notes = $('.notes')
    const error = $('.error')
    const analyzeButton = $<HTMLButtonElement>('.analyze')
    const analyzeAgainButton = $<HTMLButtonElement>('.analyze-again')
    const configureButton = $<HTMLButtonElement>('.configure')
    const saveButton = $<HTMLButtonElement>('.save')
    const claudeStatus = $('.claude-status')

    document.body.append(overlay)
    const stepsEditor = monaco.editor.create($('.steps-editor'), {
      ...editorDefaults,
      language: 'json',
      fontSize: 13,
      scrollBeyondLastLine: false,
      tabSize: 2
    })

    const relative = (path: string) =>
      path.toLowerCase().startsWith(solutionDirectory.toLowerCase())
        ? path.slice(solutionDirectory.length + 1).replace(/\\/g, '/')
        : path.replace(/\\/g, '/')
    const absolute = (path: string) => (/^[a-z]:|^\//i.test(path) ? path : `${solutionDirectory}/${path}`)
    const checkedProjects = () => [...projectList.querySelectorAll<HTMLInputElement>('input:checked')].map((b) => b.value)

    function load() {
      nameInput.value = profile.name
      projectList.replaceChildren(
        ...runnable.map((project) => {
          const label = document.createElement('label')
          label.className = 'check'
          label.innerHTML = `<input type="checkbox" /> <span></span>`
          label.querySelector('span')!.textContent = project.name
          const box = label.querySelector('input')!
          box.value = relative(project.filePath)
          box.checked = profile.projects.includes(box.value)
          box.onchange = renderState
          return label
        })
      )

      renderOptions(profile.options)
      stepsEditor.setValue(JSON.stringify({ envFile: profile.envFile, env: profile.env, steps: profile.steps }, null, 2))
      renderNotes(profile.notes ?? [])
      renderState()
    }

    // The choices Claude found, as controls; the reason under each says where it comes from.
    function renderOptions(runOptions: RunOption[]) {
      optionList.replaceChildren(
        ...runOptions.map((option) => {
          const row = document.createElement('div')
          row.className = 'run-option'
          row.dataset.id = option.id

          if (option.kind === 'toggle') {
            row.innerHTML = `<label class="check"><input type="checkbox" /> <span class="label"></span></label>`
            row.querySelector('input')!.checked = option.value
          } else {
            row.innerHTML = `<label class="field"><span class="label"></span></label>`
            const field = row.querySelector('.field')!
            if (option.kind === 'choice') {
              const select = document.createElement('select')
              for (const choice of new Set([...option.choices, option.value])) {
                const item = document.createElement('option')
                item.value = item.textContent = choice
                select.append(item)
              }
              select.value = option.value
              field.append(select)
            } else {
              const input = document.createElement('input')
              input.spellcheck = false
              input.value = option.value
              field.append(input)
            }
          }
          row.querySelector('.label')!.textContent = option.label

          if (option.reason) {
            const reason = document.createElement('div')
            reason.className = 'reason'
            reason.textContent = option.reason
            row.append(reason)
          }
          return row
        })
      )
    }

    // Reads the chosen values back from the controls.
    function chosenOptions(runOptions: RunOption[]): RunOption[] {
      return runOptions.map((option) => {
        const row = optionList.querySelector<HTMLElement>(`.run-option[data-id="${CSS.escape(option.id)}"]`)
        if (!row) return option
        if (option.kind === 'toggle') return { ...option, value: row.querySelector('input')!.checked }
        const control = row.querySelector<HTMLInputElement | HTMLSelectElement>('select, input')!
        return { ...option, value: control.value }
      })
    }

    function renderNotes(lines: string[]) {
      notes.replaceChildren(
        ...lines.map((line) => {
          const item = document.createElement('li')
          item.textContent = line
          return item
        })
      )
    }

    function renderState() {
      const hasOptions = optionList.childElementCount > 0
      const hasSteps = profile.steps.length > 0
      $('.analyze-section').hidden = hasOptions
      $('.options-section').hidden = !hasOptions
      $('.steps-section').hidden = !hasSteps
      saveButton.hidden = !hasSteps

      summary.textContent = analysis?.summary ?? ''
      if (analysis && analysis.projects !== checkedProjects().join('|')) claudeStatus.textContent = 'Projects changed, analyze again'

      // While one runs, only its own button (now Cancel) stays usable.
      for (const button of [analyzeButton, analyzeAgainButton, configureButton])
        button.disabled = busy && button.textContent !== 'Cancel'
      saveButton.disabled = busy
    }

    // Writes the fields back into the profile; false when the JSON does not hold up.
    function commit(): boolean {
      let generated: Pick<RunProfile, 'envFile' | 'env' | 'steps'>
      try {
        generated = JSON.parse(stepsEditor.getValue() || '{}')
        if (!Array.isArray(generated.steps)) throw new Error('"steps" has to be a list')
      } catch (e) {
        error.textContent = `Steps: ${e instanceof Error ? e.message : e}`
        return false
      }

      profile.name = nameInput.value.trim()
      profile.projects = checkedProjects()
      profile.options = chosenOptions(profile.options)
      profile.envFile = generated.envFile
      profile.env = generated.env
      profile.steps = generated.steps
      error.textContent = ''
      return true
    }

    // One Claude call at a time; its button turns into Cancel while it runs.
    let busy = false
    async function withClaude(button: HTMLButtonElement, waiting: string, work: () => Promise<string>) {
      if (busy) {
        await rpc('cancelRunProfileCall', {})
        return
      }

      busy = true
      const label = button.textContent
      button.textContent = 'Cancel'
      button.disabled = false
      renderState()
      const started = Date.now()
      const seconds = () => Math.round((Date.now() - started) / 1000)
      claudeStatus.textContent = waiting
      const timer = window.setInterval(() => (claudeStatus.textContent = `${waiting} ${seconds()}s`), 1000)

      try {
        claudeStatus.textContent = (await withProgress(waiting.replace('...', ''), work)).replace('{s}', String(seconds()))
      } finally {
        window.clearInterval(timer)
        busy = false
        button.textContent = label
        renderState()
      }
    }

    const analyze = (button: HTMLButtonElement) =>
      withClaude(button, 'Analyzing...', async () => {
        if (!commit()) return ''
        if (profile.projects.length === 0) return 'Pick at least one project'

        const discovery = await rpc('discoverRunOptions', { solutionPath: workspace.path, projects: profile.projects.map(absolute) })
        if (!discovery.success || !discovery.options) return discovery.message ?? 'Claude could not analyze the projects'

        profile.options = JSON.parse(discovery.options)
        analysis = { summary: discovery.summary ?? '', sessionId: discovery.sessionId, projects: profile.projects.join('|') }
        renderOptions(profile.options)
        return 'Analyzed in {s}s'
      })
    analyzeButton.onclick = () => analyze(analyzeButton)
    analyzeAgainButton.onclick = () => analyze(analyzeAgainButton)

    configureButton.onclick = () =>
      withClaude(configureButton, 'Writing steps...', async () => {
        if (!commit()) return ''
        const proposal = await rpc('proposeRunProfile', {
          solutionPath: workspace.path,
          name: profile.name,
          projects: profile.projects.map(absolute),
          options: JSON.stringify(profile.options),
          sessionId: analysis?.sessionId ?? null
        })
        if (!proposal.success || !proposal.profile) return proposal.message ?? 'Claude could not configure it'

        const generated = JSON.parse(proposal.profile)
        profile.envFile = generated.envFile
        profile.env = generated.env
        profile.steps = generated.steps ?? []
        profile.notes = generated.notes ?? []
        stepsEditor.setValue(JSON.stringify({ envFile: profile.envFile, env: profile.env, steps: profile.steps }, null, 2))
        renderNotes(profile.notes ?? [])
        renderState()
        return 'Steps written in {s}s'
      })

    function close(result: ProfileDialogResult | null) {
      if (busy) rpc('cancelRunProfileCall', {})
      stepsEditor.getModel()?.dispose()
      stepsEditor.dispose()
      overlay.remove()
      resolve(result)
    }

    overlay.querySelector<HTMLButtonElement>('.delete-profile')?.addEventListener('click', () => {
      if (busy || !confirm(`Delete run profile ${profile.name}?`)) return
      close({ action: 'delete' })
    })

    $<HTMLButtonElement>('.cancel').onclick = () => close(null)
    saveButton.onclick = () => {
      if (busy || !commit()) return
      if (!profile.name) {
        error.textContent = 'Give the profile a name'
        return
      }
      if (options.otherNames.includes(profile.name)) {
        error.textContent = `There is already a profile named ${profile.name}`
        return
      }
      close({ action: 'save', profile })
    }

    overlay.onkeydown = (e) => {
      // Escape inside the JSON editor is for its own widgets.
      if (e.key === 'Escape' && !(e.target as HTMLElement).closest('.steps-editor')) close(null)
    }

    load()
    nameInput.focus()
    if (options.isNew) nameInput.select()
  })
}
