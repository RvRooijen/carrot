import { editorDefaults, monaco } from '../editor'
import { OutputView } from './outputView'
import { withProgress } from './progress'
import { rpc } from '../rpc'
import type { RunOption, RunProfile, TryRunResult, WorkspaceInfo } from '../../../shared/protocol'

// Edit the run profiles of a solution, in two pages. Options: Claude looks at the chosen projects and offers the
// choices it found, filled in with what it recommends; Configure writes the steps from the choices made. Steps:
// the steps, and a try run that starts them once. When it does not come up, Claude looks at why and the dialog goes
// back to the options with that, and with what Claude needs to know as new options; Configure goes on from there.

export interface ProfileDialogOptions {
  workspace: WorkspaceInfo
  // A copy; the dialog changes it.
  profile: RunProfile
  isNew: boolean
  // Names of the other profiles, which this one may not take.
  otherNames: string[]
  // Runs the profile as the dialog has it, with the output in the run panel.
  tryRun(profile: RunProfile): Promise<TryRunResult>
  // What runs prints; returns a function that stops listening.
  onRunOutput(listener: (text: string) => void): () => void
}

interface Review {
  ok?: boolean
  summary?: string
  issues?: string[]
  questions?: RunOption[]
}

export type ProfileDialogResult = { action: 'save'; profile: RunProfile } | { action: 'delete' }

export function showProfileDialog(options: ProfileDialogOptions): Promise<ProfileDialogResult | null> {
  return new Promise((resolve) => {
    const { workspace, profile } = options
    const solutionDirectory = workspace.path.replace(/[\\/][^\\/]+$/, '')
    const runnable = workspace.projects.filter((p) => p.runnable)
    if (!Array.isArray(profile.options)) profile.options = []

    // Only while the dialog is open: what the analysis said, and Claude's session, which each next call goes on with.
    let analysis: { summary: string; projects: string } | null = null
    let sessionId: string | null = null
    // Options Claude asked after a try run, marked until the steps are configured again: new, changed (or with
    // the same value asked again).
    let asked = new Map<string, 'new' | 'changed' | 'asked again'>()

    const overlay = document.createElement('div')
    overlay.className = 'dialog-overlay'
    // The options page grows as it goes: projects and Analyze first, then the options.
    overlay.innerHTML = `
      <div class="dialog profiles">
        <div class="dialog-title">
          <span>${options.isNew ? 'New run profile' : 'Edit run profile'}</span>
          <span class="profile-pages">
            <button type="button" class="page-link" data-page="options">1 Options</button>
            <span class="page-arrow">›</span>
            <button type="button" class="page-link" data-page="steps">2 Steps</button>
          </span>
        </div>
        <div class="profile-editor page-options">
          <section class="profile-section">
            <label class="field-row"><span>Name</span><input name="name" spellcheck="false" /></label>
            <div class="field-row top"><span>Projects</span><div class="projects"></div></div>
          </section>
          <section class="profile-section analyze-section">
            <button type="button" class="analyze big primary">Analyze project</button>
          </section>
          <section class="profile-section feedback-section">
            <div class="section-title">Last try run</div>
            <div class="feedback-outcome"></div>
            <div class="feedback-summary"></div>
            <ul class="issues"></ul>
          </section>
          <section class="profile-section options-section">
            <div class="section-title">Options <button type="button" class="analyze-again link">Analyze again</button></div>
            <div class="summary"></div>
            <div class="run-options"></div>
          </section>
        </div>
        <div class="profile-editor page-steps">
          <section class="profile-section steps-section">
            <ul class="notes"></ul>
            <div class="steps-editor"></div>
          </section>
          <section class="profile-section try-output-section">
            <div class="section-title">Run output</div>
            <pre class="output try-output"></pre>
          </section>
        </div>
        <div class="error"></div>
        <div class="buttons">
          ${options.isNew ? '' : '<button type="button" class="delete-profile">Delete</button>'}
          <span class="claude-status"></span>
          <span class="spacer"></span>
          <button type="button" class="configure primary">Configure steps</button>
          <button type="button" class="try-run">Try run</button>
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
    const tryRunButton = $<HTMLButtonElement>('.try-run')
    const feedbackSection = $('.feedback-section')
    const feedbackOutcome = $('.feedback-outcome')
    const feedbackSummary = $('.feedback-summary')
    const issues = $('.issues')
    const saveButton = $<HTMLButtonElement>('.save')
    const claudeStatus = $('.claude-status')
    const tryOutputSection = $('.try-output-section')
    tryOutputSection.hidden = true
    // Locations in it would open behind the dialog, so they do nothing here.
    const tryOutput = new OutputView($('.try-output'), () => {})
    let watching = false
    const stopListening = options.onRunOutput((text) => {
      if (watching) tryOutput.append(text)
    })

    // A profile that has steps opens on them.
    let page: 'options' | 'steps' = profile.steps.length ? 'steps' : 'options'

    document.body.append(overlay)
    const stepsEditor = monaco.editor.create($('.steps-editor'), {
      ...editorDefaults,
      language: 'json',
      fontSize: 13,
      scrollBeyondLastLine: false,
      tabSize: 2
    })
    // A new profile is saved only once its steps came up in a try run: the steps (as in the editor) that did.
    let cameUp: string | null = null
    stepsEditor.onDidChangeModelContent(() => renderState())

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
          const mark = asked.get(option.id)
          row.className = `run-option${mark ? ` asked ${mark.replace(' ', '-')}` : ''}`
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
          if (mark) {
            const badge = document.createElement('span')
            badge.className = 'asked-badge'
            badge.textContent = mark
            row.querySelector('.label')!.append(badge)
          }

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
      notes.replaceChildren(...lines.map(listItem))
    }

    function listItem(line: string) {
      const item = document.createElement('li')
      item.textContent = line
      return item
    }

    function showSteps(generated: Pick<RunProfile, 'envFile' | 'env' | 'steps' | 'notes'>) {
      profile.envFile = generated.envFile
      profile.env = generated.env
      profile.steps = generated.steps ?? []
      profile.notes = generated.notes ?? []
      stepsEditor.setValue(JSON.stringify({ envFile: profile.envFile, env: profile.env, steps: profile.steps }, null, 2))
      renderNotes(profile.notes)
    }

    // A try run that did not come up, in short: where it stopped, and what Claude made of it. Empty clears it.
    function showFeedback(result: TryRunResult | null, review: Review | null) {
      feedbackOutcome.textContent = result ? outcomeText(result) : ''
      feedbackSummary.textContent = review?.summary ?? ''
      issues.replaceChildren(...(review?.issues ?? []).map(listItem))
      feedbackSection.hidden = !result
    }

    function outcomeText(result: TryRunResult) {
      const failed = result.steps.find((s) => s.state === 'failed')
      const waiting = result.steps.filter((s) => s.kind === 'project' && s.state === 'started').map((s) => s.name)
      if (failed) return `${failed.name} failed${failed.exitCode ? ` (exit code ${failed.exitCode})` : ''}`
      if (result.outcome === 'timeout') return `Not ready after three minutes: ${waiting.join(', ') || 'nothing started'}`
      if (result.outcome === 'exited') return 'Stopped before everything was ready'
      return 'Came up'
    }

    // The questions become options, next to the ones there are; one with the same id is replaced.
    function addQuestions(questions: RunOption[]) {
      profile.options = chosenOptions(profile.options)
      for (const question of questions) {
        const index = profile.options.findIndex((o) => o.id === question.id)
        const before = profile.options[index]
        if (index >= 0) profile.options[index] = question
        else profile.options.push(question)
        const same = before && JSON.stringify({ ...before, reason: undefined }) === JSON.stringify({ ...question, reason: undefined })
        asked.set(question.id, !before ? 'new' : same ? 'asked again' : 'changed')
      }
      renderOptions(profile.options)
    }

    function showPage(next: 'options' | 'steps') {
      page = next
      renderState()
      if (page === 'steps') stepsEditor.layout()
      else optionList.querySelector('.asked')?.scrollIntoView({ block: 'center' })
    }

    function renderState() {
      const hasOptions = optionList.childElementCount > 0
      const hasSteps = profile.steps.length > 0
      const onSteps = page === 'steps'
      $('.page-options').hidden = onSteps
      $('.page-steps').hidden = !onSteps
      for (const link of overlay.querySelectorAll<HTMLButtonElement>('.page-link')) {
        link.classList.toggle('current', link.dataset.page === page)
        link.disabled = busy || (link.dataset.page === 'steps' && !hasSteps)
      }

      $('.analyze-section').hidden = hasOptions
      $('.options-section').hidden = !hasOptions
      configureButton.hidden = onSteps || !hasOptions

      // For a new profile Try run takes the place of Save until the steps as they are came up; an edit after that
      // asks for another try.
      const tried = cameUp !== null && cameUp === stepsEditor.getValue()
      saveButton.hidden = !onSteps || !hasSteps || (options.isNew && !tried)
      tryRunButton.hidden = !onSteps || !hasSteps || (options.isNew && tried && !busy)
      tryRunButton.classList.toggle('primary', options.isNew)

      summary.textContent = analysis?.summary ?? ''
      if (analysis && analysis.projects !== checkedProjects().join('|')) claudeStatus.textContent = 'Projects changed, analyze again'

      // While one runs, only its own button (now Cancel) stays usable.
      for (const button of [analyzeButton, analyzeAgainButton, configureButton, tryRunButton])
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

    // One Claude call (or try run) at a time; its button turns into Cancel while it runs. work can say it is in
    // another phase now, which also changes what Cancel stops.
    let busy = false
    let cancelled = false
    const cancelClaude = () => rpc('cancelRunProfileCall', {})
    let cancel: () => unknown = cancelClaude
    type Phase = (waiting: string, stop?: () => unknown) => void

    async function withClaude(button: HTMLButtonElement, waiting: string, work: (phase: Phase) => Promise<string>) {
      if (busy) {
        cancelled = true
        await cancel()
        return
      }

      busy = true
      cancelled = false
      const label = button.textContent
      button.textContent = 'Cancel'
      button.disabled = false
      renderState()
      let started = Date.now()
      const seconds = () => Math.round((Date.now() - started) / 1000)
      claudeStatus.textContent = waiting
      const timer = window.setInterval(() => (claudeStatus.textContent = `${waiting} ${seconds()}s`), 1000)
      const phase: Phase = (next, stop = cancelClaude) => {
        waiting = next
        cancel = stop
        started = Date.now()
        claudeStatus.textContent = waiting
      }

      try {
        claudeStatus.textContent = (await withProgress(waiting.replace('...', ''), () => work(phase))).replace('{s}', String(seconds()))
      } catch (e) {
        claudeStatus.textContent = String(e instanceof Error ? e.message : e)
      } finally {
        window.clearInterval(timer)
        busy = false
        cancel = cancelClaude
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
        analysis = { summary: discovery.summary ?? '', projects: profile.projects.join('|') }
        sessionId = discovery.sessionId
        asked = new Map()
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
          sessionId
        })
        if (!proposal.success || !proposal.profile) return proposal.message ?? 'Claude could not configure it'

        sessionId = proposal.sessionId ?? sessionId
        asked = new Map()
        showFeedback(null, null)
        renderOptions(profile.options)
        showSteps(JSON.parse(proposal.profile))
        showPage('steps')
        return 'Steps written in {s}s'
      })

    // Every project needs its ready line, or the try run cannot tell it came up.
    tryRunButton.onclick = () =>
      withClaude(tryRunButton, 'Running...', async (phase) => {
        if (!commit()) return ''
        const withoutReady = profile.steps.filter((s) => s.kind === 'project' && !s.ready).map((s) => s.name)
        if (withoutReady.length) return `No ready line for ${withoutReady.join(', ')}: Configure steps again or add "ready"`

        phase('Running...', () => window.ide.stop('run'))
        const tried = stepsEditor.getValue()
        tryOutput.clear()
        tryOutputSection.hidden = false
        stepsEditor.layout()
        watching = true
        const result = await options.tryRun(structuredClone(profile)).finally(() => {
          watching = false
          tryOutput.flush()
        })
        if (cancelled) return 'Try run stopped'
        if (result.outcome === 'ready') cameUp = tried
        renderState()

        phase('Claude looks at the run...')
        const answer = await rpc('reviewTryRun', {
          solutionPath: workspace.path,
          name: profile.name,
          projects: profile.projects.map(absolute),
          options: JSON.stringify(profile.options),
          profile: JSON.stringify({ envFile: profile.envFile, env: profile.env, steps: profile.steps }),
          result: JSON.stringify(result),
          sessionId
        })
        const review = answer.success && answer.review ? (JSON.parse(answer.review) as Review) : null
        if (answer.success) sessionId = answer.sessionId ?? sessionId
        if (review?.questions?.length) addQuestions(review.questions)

        // Back to the options when it did not come up or Claude needs to know something, with why.
        if (result.outcome !== 'ready' || review?.questions?.length) {
          showFeedback(result, review)
          showPage('options')
          return review ? 'Did not come up: check the options and Configure steps again' : (answer.message ?? 'Did not come up')
        }
        showFeedback(null, null)
        return review && !review.ok ? `Came up, with issues: ${review.issues?.join(' ') ?? review.summary ?? ''}` : 'Came up fine'
      })

    function close(result: ProfileDialogResult | null) {
      if (busy) rpc('cancelRunProfileCall', {})
      stopListening()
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
    for (const link of overlay.querySelectorAll<HTMLButtonElement>('.page-link')) link.onclick = () => showPage(link.dataset.page as 'options' | 'steps')
    saveButton.onclick = () => {
      if (busy || saveButton.hidden || !commit()) return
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
    showFeedback(null, null)
    if (page === 'steps') stepsEditor.layout()
    nameInput.focus()
    if (options.isNew) nameInput.select()
  })
}
