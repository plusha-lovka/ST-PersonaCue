/**
 * PersonaCue — smarter Impersonate for SillyTavern.
 *
 * Three tools that cover the usual situations when writing as {{user}}:
 *   1. Impersonate with an instruction  — "I know what I want":   tell the model what should happen.
 *   2. Continue from the cursor         — "I've already started": the model picks up where the text stops.
 *   3. Rewrite the selection            — "all good but one phrase": regenerate only the selected fragment.
 *
 * Everything works on the chat input (#send_textarea) and never touches the chat itself.
 * Generation goes through generateQuietPrompt, so the model sees the full context
 * (character card, chat history, World Info, presets) plus our instruction at the end.
 */

const MODULE = 'personacue';
const LOG = '[PersonaCue]';
const CURSOR_MARK = '⟦CURSOR⟧';
const UNDO_LIMIT = 30;

/* ------------------------------------------------------------------ */
/* Default prompt templates                                            */
/* ------------------------------------------------------------------ */

const DEFAULT_TEMPLATES = Object.freeze({
    impersonateTemplate:
`[Pause the roleplay. Write the next message of {{user}}, the user's character, exactly as {{user}} would write it.
- Write strictly from {{user}}'s side: {{user}}'s speech, actions and thoughts. Do not write lines or decide actions for {{char}} or any other character.
- Match the language, tense, narrative person, length and formatting of {{user}}'s previous messages.
{{direction}}
Reply with the message text only: no name prefix, no notes, no quotation marks around the whole message.]`,

    continueTemplate:
`[Pause the roleplay. {{user}} is writing their next message and has an unfinished draft. The cursor position is marked with ${CURSOR_MARK}.

<draft>
{{draft_before}}${CURSOR_MARK}{{draft_after}}
</draft>

Write the text that should be inserted at ${CURSOR_MARK}.
- Continue from the exact point where the text before the cursor stops — mid-sentence if it stops mid-sentence.
- If there is text after the cursor, the new text must lead seamlessly into it.
- Stay in {{user}}'s voice, language, tense and formatting. Do not write lines or decide actions for {{char}}.
- Keep the addition proportionate: finish the thought and stop at a natural point (usually one to four sentences) unless the direction says otherwise.
{{direction}}
Reply with the inserted text only. Do not repeat the draft, do not include the marker or the tags, no commentary.]`,

    rewriteTemplate:
`[Pause the roleplay. {{user}} is editing their next message. One fragment of the draft is marked with <rewrite>…</rewrite>.

<draft>
{{draft_before}}<rewrite>{{selection}}</rewrite>{{draft_after}}
</draft>

Write a new version of the marked fragment only.
- It must be a fresh alternative, not a copy, but it keeps the same role in the text and fits seamlessly with the text before and after it (grammar, punctuation, capitalisation).
- Keep roughly the same length and the same formatting conventions (e.g. *actions*, "speech") unless the direction says otherwise.
- Stay in {{user}}'s voice and language. Do not write lines or decide actions for {{char}}.
{{direction}}
Reply with the replacement fragment only — no tags, no quotation marks around it, no commentary.]`,

    directionTemplate:
`- Author's direction — follow it faithfully, but express it in-character rather than retelling it: {{instruction}}`,

    rawSystemTemplate:
`You are a skilled co-author in an ongoing roleplay between {{user}} and {{char}}. Your job is to help the player of {{user}} write {{user}}'s messages. Below are the character, the setting and the chat so far.`,
});

const ROLES = ['system', 'user', 'assistant'];

const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    compact: false,
    hotkeys: true,
    selectResult: true,
    stripName: true,
    clearInstruction: false,
    responseLength: 0,
    usePreset: true,
    role: 'system',
    rawWorldInfo: true,
    history: [],
    ...DEFAULT_TEMPLATES,
});

const HISTORY_LIMIT = 20;

/* ------------------------------------------------------------------ */
/* i18n (Russian / English)                                            */
/* ------------------------------------------------------------------ */

const STRINGS = {
    en: {
        placeholder: 'Instruction (optional): what should happen, tone, length…',
        impersonate: 'Impersonate',
        continue: 'Continue',
        rewrite: 'Rewrite',
        undo: 'Undo',
        stop: 'Stop',
        tipImpersonate: 'Write {{user}}\'s message from scratch, following the instruction.\nReplaces the current draft (Undo restores it).\nCtrl+Alt+I',
        tipContinue: 'Continue the draft from the cursor position.\nIf text is selected, it is replaced with a new continuation (re-roll).\nCtrl+Alt+C',
        tipRewrite: 'Regenerate only the selected fragment; the instruction is applied to it.\nClick again to get another variant.\nCtrl+Alt+R',
        tipUndo: 'Undo the last PersonaCue change\nCtrl+Alt+Z',
        tipStop: 'Stop generation',
        tipInstruction: 'Enter runs the highlighted action:\nselection → Rewrite, draft → Continue, empty → Impersonate',
        busy: 'PersonaCue is already generating',
        noChat: 'Open a chat first',
        selectFirst: 'Select the fragment you want to rewrite',
        empty: 'The model returned an empty response',
        stopped: 'Generation stopped',
        failed: 'Generation failed',
        nothingToUndo: 'Nothing to undo',
        wandToggle: 'PersonaCue bar',
        // settings
        sEnabled: 'Show the PersonaCue bar above the input',
        sCompact: 'Compact bar (icons only)',
        sHotkeys: 'Hotkeys: Ctrl+Alt+I / C / R / Z',
        sSelect: 'Select generated fragment (click Continue/Rewrite again to re-roll it)',
        sStripName: 'Remove "{{user}}:" prefix from replies',
        sClear: 'Clear the instruction after a successful generation',
        sLength: 'Response length override, tokens (0 = use preset)',
        sTemplates: 'Prompt templates',
        sTplHelp: 'Macros: {{user}}, {{char}} and other ST macros; {{direction}} — the instruction block (removed when the instruction is empty); {{draft_before}} / {{draft_after}} — text before / after the cursor or selection; {{selection}} — selected fragment; {{instruction}} — instruction text (direction block only).',
        sTplImpersonate: 'Impersonate',
        sTplContinue: 'Continue from cursor',
        sTplRewrite: 'Rewrite selection',
        sTplDirection: 'Instruction block',
        sReset: 'Reset',
        sClearHistory: 'Clear instruction history',
        historyCleared: 'Instruction history cleared',
        presetOn: 'Preset: ON — the full prompt of your preset is used (main prompt, preset prompts, World Info, character card).\nClick to switch to a clean prompt without the preset.',
        presetOff: 'Preset: OFF — a clean prompt: character card, persona, World Info and chat history, without the preset\'s prompts and prefill.\nClick to use the preset.',
        roleTip: 'Role of the PersonaCue instruction message: {{role}}.\nClick to switch system → user → assistant.',
        sMode: 'Generation',
        sUsePreset: 'Use the preset (main prompt, preset prompts, jailbreak, prefill). Off = clean prompt without the preset',
        sRawWI: 'Include World Info when the preset is off',
        sRole: 'Role of the instruction message',
        sRoleHelp: 'system — like ST\'s own quiet prompts; user — the most compatible choice; assistant — sent as a prefill, which many modern models (e.g. newer Claude and GPT) reject. The instruction is always moved to the very end of the request, so a preset\'s assistant prefill no longer ends the request. Works for Chat Completion; with Text Completion the role applies when the preset is off.',
        sTplRawSystem: 'System prompt without the preset',
    },
    ru: {
        placeholder: 'Инструкция (необязательно): что должно произойти, тон, длина…',
        impersonate: 'Отыграть',
        continue: 'Продолжить',
        rewrite: 'Переписать',
        undo: 'Отменить',
        stop: 'Стоп',
        tipImpersonate: 'Написать сообщение за {{user}} с нуля по инструкции.\nЗаменяет текущий черновик (вернуть — «Отменить»).\nCtrl+Alt+I',
        tipContinue: 'Продолжить черновик с позиции курсора.\nЕсли текст выделен — он заменяется новым продолжением (перегенерация).\nCtrl+Alt+C',
        tipRewrite: 'Перегенерировать только выделенный фрагмент; инструкция применяется к нему.\nНажмите ещё раз — получите другой вариант.\nCtrl+Alt+R',
        tipUndo: 'Отменить последнее изменение PersonaCue\nCtrl+Alt+Z',
        tipStop: 'Остановить генерацию',
        tipInstruction: 'Enter запускает подсвеченное действие:\nвыделение → Переписать, черновик → Продолжить, пусто → Отыграть',
        busy: 'PersonaCue уже генерирует',
        noChat: 'Сначала откройте чат',
        selectFirst: 'Выделите фрагмент, который нужно переписать',
        empty: 'Модель вернула пустой ответ',
        stopped: 'Генерация остановлена',
        failed: 'Ошибка генерации',
        nothingToUndo: 'Нечего отменять',
        wandToggle: 'Панель PersonaCue',
        sEnabled: 'Показывать панель PersonaCue над полем ввода',
        sCompact: 'Компактная панель (только иконки)',
        sHotkeys: 'Горячие клавиши: Ctrl+Alt+I / C / R / Z',
        sSelect: 'Выделять сгенерированный фрагмент (повторное нажатие «Продолжить»/«Переписать» перегенерирует его)',
        sStripName: 'Убирать префикс «{{user}}:» из ответа',
        sClear: 'Очищать инструкцию после успешной генерации',
        sLength: 'Длина ответа, токены (0 = из пресета)',
        sTemplates: 'Шаблоны промптов',
        sTplHelp: 'Макросы: {{user}}, {{char}} и другие макросы ST; {{direction}} — блок инструкции (удаляется, если инструкция пустая); {{draft_before}} / {{draft_after}} — текст до / после курсора или выделения; {{selection}} — выделенный фрагмент; {{instruction}} — текст инструкции (только в блоке инструкции).',
        sTplImpersonate: 'Отыгрыш',
        sTplContinue: 'Продолжение от курсора',
        sTplRewrite: 'Перегенерация выделенного',
        sTplDirection: 'Блок инструкции',
        sReset: 'Сбросить',
        sClearHistory: 'Очистить историю инструкций',
        historyCleared: 'История инструкций очищена',
        presetOn: 'Пресет: ВКЛ — используется весь промпт пресета (main prompt, промпты пресета, World Info, карточка).\nНажмите, чтобы перейти на чистый промпт без пресета.',
        presetOff: 'Пресет: ВЫКЛ — чистый промпт: карточка, персона, World Info и история чата, без промптов и префилла пресета.\nНажмите, чтобы использовать пресет.',
        roleTip: 'Роль сообщения с инструкцией PersonaCue: {{role}}.\nНажмите, чтобы переключить system → user → assistant.',
        sMode: 'Генерация',
        sUsePreset: 'Учитывать пресет (main prompt, промпты пресета, джейлбрейк, префилл). Выкл. — чистый промпт без пресета',
        sRawWI: 'Добавлять World Info, когда пресет выключен',
        sRole: 'Роль сообщения с инструкцией',
        sRoleHelp: 'system — как у тихих запросов ST; user — самый совместимый вариант; assistant — уходит как префилл, который многие современные модели (например, новые Claude и GPT) не принимают. Инструкция всегда переносится в самый конец запроса, поэтому assistant-префилл пресета больше не оказывается последним. Работает для Chat Completion; в Text Completion роль применяется, когда пресет выключен.',
        sTplRawSystem: 'Системный промпт без пресета',
    },
};

function detectLang() {
    const lang = String(localStorage.getItem('language') || navigator.language || 'en').toLowerCase();
    return lang.startsWith('ru') ? 'ru' : 'en';
}

const LANG = detectLang();
const t = (key) => STRINGS[LANG][key] ?? STRINGS.en[key] ?? key;

/* ------------------------------------------------------------------ */
/* Context / settings helpers                                          */
/* ------------------------------------------------------------------ */

const ctx = () => SillyTavern.getContext();

function settings() {
    const c = ctx();
    if (!c.extensionSettings[MODULE]) {
        c.extensionSettings[MODULE] = structuredClone(DEFAULT_SETTINGS);
    }
    const s = c.extensionSettings[MODULE];
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (s[key] === undefined) s[key] = structuredClone(value);
    }
    if (!Array.isArray(s.history)) s.history = [];
    return s;
}

const save = () => ctx().saveSettingsDebounced();

function isMobileDevice() {
    try {
        return typeof ctx().isMobile === 'function' ? Boolean(ctx().isMobile()) : false;
    } catch {
        return false;
    }
}

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[ch]);
const textarea = () => /** @type {HTMLTextAreaElement|null} */ (document.getElementById('send_textarea'));

/* ------------------------------------------------------------------ */
/* Prompt building                                                     */
/* ------------------------------------------------------------------ */

/**
 * Fills a template: ST macros ({{user}}, {{char}}, …) are substituted in the template text,
 * our own placeholders are filled with raw values afterwards (so draft text is inserted verbatim).
 * @param {string} template
 * @param {Record<string, string>} vars
 */
export function fillTemplate(template, vars) {
    let text = String(template ?? '');

    // Drop the whole {{direction}} line when there is no instruction.
    if ('direction' in vars && !vars.direction) {
        text = text.replace(/^[ \t]*\{\{direction\}\}[ \t]*(\r?\n)?/gim, '');
        text = text.replace(/\{\{direction\}\}/gi, '');
    }

    const keys = Object.keys(vars);
    keys.forEach((key, i) => {
        text = text.replace(new RegExp(`\\{\\{${escapeRegex(key)}\\}\\}`, 'gi'), `${i}`);
    });

    const c = ctx();
    if (typeof c.substituteParams === 'function') {
        text = c.substituteParams(text);
    }

    keys.forEach((key, i) => {
        text = text.split(`${i}`).join(String(vars[key] ?? ''));
    });

    return text.replace(/\n{3,}/g, '\n\n').trim();
}

function buildDirection(instruction) {
    const value = String(instruction ?? '').trim();
    if (!value) return '';
    return fillTemplate(settings().directionTemplate, { instruction: value });
}

/* ------------------------------------------------------------------ */
/* Output post-processing                                              */
/* ------------------------------------------------------------------ */

/**
 * Removes reasoning, wrappers, our markers and the "{{user}}:" prefix.
 * @param {string} raw
 */
export function cleanOutput(raw) {
    let text = String(raw ?? '');

    // Reasoning blocks that slipped through.
    text = text.replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '');
    text = text.replace(/^[\s\S]*?<\/(think|thinking|reasoning)>/i, '');

    // Whole reply wrapped in a code fence.
    const fence = text.trim().match(/^```[\w-]*\n([\s\S]*?)\n?```$/);
    if (fence) text = fence[1];

    // Our own markup echoed back.
    text = text.split(CURSOR_MARK).join('');
    text = text.replace(/<\/?(rewrite|draft|insert|insertion|continuation|reply|message|fragment)>/gi, '');

    if (settings().stripName) {
        const names = [ctx().name1].filter(Boolean);
        for (const name of names) {
            const re = new RegExp(`^\\s*(?:\\*\\*)?${escapeRegex(name)}(?:\\*\\*)?\\s*:[ \\t]*`, 'i');
            text = text.replace(re, '');
        }
    }

    return text;
}

/**
 * Removes the start of `generated` if the model repeated the end of `before`.
 * @param {string} before
 * @param {string} generated
 */
export function removeLeadingOverlap(before, generated) {
    const left = before.trimEnd();
    if (!left || !generated) return generated;
    if (generated.startsWith(left)) return generated.slice(left.length).trimStart();
    const max = Math.min(left.length, generated.length, 600);
    for (let k = max; k >= 12; k--) {
        if (left.endsWith(generated.slice(0, k))) {
            return generated.slice(k).trimStart();
        }
    }
    return generated;
}

/**
 * Removes the end of `generated` if the model repeated the beginning of `after`.
 * @param {string} generated
 * @param {string} after
 */
export function removeTrailingOverlap(generated, after) {
    const right = after.trimStart();
    if (!right || !generated) return generated;
    if (generated.endsWith(right)) return generated.slice(0, generated.length - right.length).trimEnd();
    const max = Math.min(right.length, generated.length, 600);
    for (let k = max; k >= 12; k--) {
        if (right.startsWith(generated.slice(generated.length - k))) {
            return generated.slice(0, generated.length - k).trimEnd();
        }
    }
    return generated;
}

const count = (text, ch) => text.split(ch).length - 1;

/**
 * Whether a space is needed when gluing `left` and `right` together.
 * @param {string} left
 * @param {string} right
 */
export function needsSpace(left, right) {
    if (!left || !right) return false;
    const l = left[left.length - 1];
    const r = right[0];
    if (/\s/.test(l) || /\s/.test(r)) return false;
    if (/[,.;:!?…)\]}»”’]/.test(r)) return false;
    if (/[([{«„“‘]/.test(l)) return false;
    // Symmetric markers: * for actions, " for speech, _ / ~ for emphasis.
    if (/[*"_~]/.test(l) && count(left, l) % 2 === 1) return false; // `left` ends with an opening marker
    if (/[*"_~]/.test(r) && count(left, r) % 2 === 1) return false; // `right` starts with a closing marker
    if (l === '-' && /\w-$/.test(left)) return false; // hyphenated word
    return true;
}

/** Strips quotation marks around the whole fragment if the original fragment had none. */
function unwrapQuotes(text, original) {
    const pairs = [['"', '"'], ['«', '»'], ['“', '”'], ['\'', '\'']];
    const trimmed = text.trim();
    for (const [open, close] of pairs) {
        if (trimmed.length > 1 && trimmed.startsWith(open) && trimmed.endsWith(close) && !original.trim().startsWith(open)) {
            const inner = trimmed.slice(open.length, trimmed.length - close.length);
            if (!inner.includes(open) && !inner.includes(close)) return inner;
        }
    }
    return text;
}

/* ------------------------------------------------------------------ */
/* Textarea editing + undo                                             */
/* ------------------------------------------------------------------ */

/** @type {{value: string, start: number, end: number}[]} */
const undoStack = [];

function snapshot() {
    const el = textarea();
    return { value: el.value, start: el.selectionStart, end: el.selectionEnd };
}

function pushUndo(snap) {
    undoStack.push(snap);
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    refreshState();
}

function notifyInput(el) {
    el.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * Replaces [start, end) of the input with `text`. On desktop goes through execCommand
 * so the browser's own Ctrl+Z keeps working.
 */
function replaceRange(start, end, text) {
    const el = textarea();
    const expected = el.value.slice(0, start) + text + el.value.slice(end);

    if (!isMobileDevice()) {
        try {
            el.focus();
            el.setSelectionRange(start, end);
            document.execCommand('insertText', false, text);
        } catch (error) {
            console.debug(LOG, 'execCommand failed', error);
        }
    }

    if (el.value !== expected) {
        el.value = expected;
        notifyInput(el);
    }
}

function setSelection(start, end) {
    const el = textarea();
    if (!isMobileDevice()) el.focus();
    el.setSelectionRange(start, end);
    refreshState();
}

function undo() {
    const snap = undoStack.pop();
    if (!snap) {
        toastr.info(t('nothingToUndo'));
        return;
    }
    const el = textarea();
    replaceRange(0, el.value.length, snap.value);
    setSelection(Math.min(snap.start, snap.value.length), Math.min(snap.end, snap.value.length));
}

/* ------------------------------------------------------------------ */
/* Generation                                                          */
/* ------------------------------------------------------------------ */

let busy = false;
let stopRequested = false;

function responseLengthOverride() {
    const length = Number(settings().responseLength);
    return Number.isFinite(length) && length > 0 ? Math.round(length) : null;
}

function currentRole() {
    const role = settings().role;
    return ROLES.includes(role) ? role : 'system';
}

/**
 * Instruction waiting to be re-roled / moved to the end of the next Chat Completion request.
 * @type {{ text: string, role: string } | null}
 */
let pendingInjection = null;

/**
 * CHAT_COMPLETION_PROMPT_READY handler: SillyTavern always sends quiet prompts as a system
 * message somewhere among the preset's control prompts. Pull our instruction out, give it the
 * chosen role and put it last, so nothing (e.g. a preset's assistant prefill) comes after it.
 */
function onChatCompletionPromptReady(data) {
    if (!pendingInjection || !data || data.dryRun || !Array.isArray(data.chat)) return;
    const { text, role } = pendingInjection;
    const chat = data.chat;
    const key = text.slice(0, 80);

    for (let i = chat.length - 1; i >= 0; i--) {
        const message = chat[i];
        if (typeof message?.content !== 'string' || !message.content.includes(key)) continue;

        const content = message.content;
        const exact = content.indexOf(text);
        let ours;
        let rest;
        if (exact !== -1) {
            ours = text;
            rest = content.slice(0, exact) + content.slice(exact + text.length);
        } else {
            // Macros inside the draft were substituted by ST: take everything from our prefix on.
            const start = content.indexOf(key);
            ours = content.slice(start);
            rest = content.slice(0, start);
        }

        if (rest.trim()) message.content = rest.trim();
        else chat.splice(i, 1);

        chat.push({ role, content: ours.trim() });
        pendingInjection = null;
        return;
    }
}

/** Mode 1: full preset (generateQuietPrompt). */
async function generateWithPreset(prompt) {
    const c = ctx();
    const fn = c.generateQuietPrompt;
    if (typeof fn !== 'function') throw new Error('generateQuietPrompt is not available in this SillyTavern version');

    const responseLength = responseLengthOverride();
    pendingInjection = c.mainApi === 'openai' ? { text: prompt, role: currentRole() } : null;
    try {
        // SillyTavern ≥ 1.13 takes an options object; older versions take positional arguments.
        if (fn.length <= 1) {
            return await fn({ quietPrompt: prompt, quietName: c.name1, responseLength, removeReasoning: true });
        }
        return await fn(prompt, false, false, null, c.name1, responseLength);
    } finally {
        pendingInjection = null;
    }
}

async function countTokens(text) {
    const c = ctx();
    try {
        if (typeof c.getTokenCountAsync === 'function') return await c.getTokenCountAsync(text);
    } catch (error) {
        console.debug(LOG, 'token count failed', error);
    }
    return Math.ceil(text.length / 3);
}

function contextBudget() {
    const c = ctx();
    const isCC = c.mainApi === 'openai';
    const maxContext = Number(isCC ? c.chatCompletionSettings?.openai_max_context : c.maxContext) || 8192;
    const response = responseLengthOverride() ?? (Number(isCC ? c.chatCompletionSettings?.openai_max_tokens : c.textCompletionSettings?.amount_gen) || 400);
    return { maxContext, response };
}

/** Builds the context block (card, persona, World Info, chat transcript) for the no-preset mode. */
export async function buildRawContext(instructionPrompt) {
    const c = ctx();
    const s = settings();
    const fields = typeof c.getCharacterCardFields === 'function' ? (c.getCharacterCardFields() ?? {}) : {};
    const user = c.name1 || 'User';
    const char = c.name2 || 'Character';

    const sections = [fillTemplate(s.rawSystemTemplate, {})];
    const character = [fields.description, fields.personality && `${char}'s personality: ${fields.personality}`].filter(Boolean).join('\n\n');
    if (character) sections.push(`<character name="${char}">\n${character}\n</character>`);
    if (fields.scenario) sections.push(`<scenario>\n${fields.scenario}\n</scenario>`);
    if (fields.persona) sections.push(`<persona name="${user}">\n${fields.persona}\n</persona>`);

    const messages = (Array.isArray(c.chat) ? c.chat : [])
        .filter((m) => m && !m.is_system && typeof m.mes === 'string' && m.mes.trim())
        .map((m) => `${m.name || (m.is_user ? user : char)}: ${m.mes.trim()}`);

    if (s.rawWorldInfo && typeof c.getWorldInfoPrompt === 'function') {
        try {
            const { maxContext } = contextBudget();
            const scan = [...messages].reverse();
            const globalScanData = {
                personaDescription: fields.persona ?? '',
                characterDescription: fields.description ?? '',
                characterPersonality: fields.personality ?? '',
                characterDepthPrompt: fields.charDepthPrompt ?? '',
                scenario: fields.scenario ?? '',
                creatorNotes: fields.creatorNotes ?? '',
                trigger: 'quiet',
            };
            const wi = await c.getWorldInfoPrompt(scan, maxContext, true, globalScanData);
            const lore = [wi?.worldInfoBefore, wi?.worldInfoAfter].filter((x) => x && String(x).trim()).join('\n').trim();
            if (lore) sections.push(`<lore>\n${lore}\n</lore>`);
        } catch (error) {
            console.warn(LOG, 'World Info scan failed', error);
        }
    }

    const head = sections.join('\n\n');
    const { maxContext, response } = contextBudget();
    let budget = maxContext - response - (await countTokens(head)) - (await countTokens(instructionPrompt)) - 64;

    const picked = [];
    for (let i = messages.length - 1; i >= 0; i--) {
        const cost = await countTokens(messages[i]) + 2;
        if (cost > budget) break;
        budget -= cost;
        picked.unshift(messages[i]);
    }

    const transcript = picked.length ? `\n\n<chat>\n${picked.join('\n\n')}\n</chat>` : '';
    return head + transcript;
}

/** Mode 2: clean prompt without the preset (generateRaw). */
async function generateWithoutPreset(prompt) {
    const c = ctx();
    const fn = c.generateRaw;
    if (typeof fn !== 'function') throw new Error('generateRaw is not available in this SillyTavern version');

    const isCC = c.mainApi === 'openai';
    const contextBlock = await buildRawContext(prompt);
    const messages = [
        { role: 'system', content: contextBlock },
        { role: currentRole(), content: prompt },
    ];
    // Text Completion: no "Name:" prefixes on our own blocks; in plain (non-instruct) mode start the reply as {{user}}.
    if (!isCC) messages.forEach((m) => { m.name = ''; });
    const instruct = Boolean(c.powerUserSettings?.instruct?.enabled);
    const prefill = !isCC && !instruct ? `${c.name1}:` : '';
    const responseLength = responseLengthOverride();

    if (fn.length <= 1) {
        return await fn({ prompt: messages, systemPrompt: '', responseLength, prefill, trimNames: true });
    }
    return await fn(messages, null, false, false, '', responseLength);
}

async function generateText(prompt) {
    return settings().usePreset ? await generateWithPreset(prompt) : await generateWithoutPreset(prompt);
}

/**
 * Runs a quiet generation with UI locking. Returns null when cancelled / failed.
 * @param {string} prompt
 * @param {string} action
 */
async function runGeneration(prompt, action) {
    if (busy) {
        toastr.warning(t('busy'));
        return null;
    }
    const c = ctx();
    const chatId = typeof c.getCurrentChatId === 'function' ? c.getCurrentChatId() : c.chatId;
    if (!chatId) {
        toastr.warning(t('noChat'));
        return null;
    }

    const el = textarea();
    busy = true;
    stopRequested = false;
    setBusy(action, true);
    el.readOnly = true;

    try {
        const result = await generateText(prompt);
        if (stopRequested) {
            toastr.info(t('stopped'));
            return null;
        }
        return String(result ?? '');
    } catch (error) {
        if (stopRequested || error?.name === 'AbortError') {
            toastr.info(t('stopped'));
        } else {
            console.error(LOG, error);
            toastr.error(String(error?.message || error), t('failed'));
        }
        return null;
    } finally {
        el.readOnly = false;
        busy = false;
        setBusy(action, false);
    }
}

function stop() {
    if (!busy) return;
    stopRequested = true;
    try {
        ctx().stopGeneration();
    } catch (error) {
        console.warn(LOG, error);
    }
}

function currentInstruction(override) {
    if (typeof override === 'string' && override.trim()) return override.trim();
    return String($('#pc_instruction').val() ?? '').trim();
}

function afterSuccess(instruction) {
    if (instruction) rememberInstruction(instruction);
    if (instruction && settings().clearInstruction) $('#pc_instruction').val('');
    refreshState();
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

/** "I know what I want": write the whole message from an instruction. */
async function actImpersonate(override) {
    const s = settings();
    const instruction = currentInstruction(override);
    const prompt = fillTemplate(s.impersonateTemplate, { direction: buildDirection(instruction) });

    const raw = await runGeneration(prompt, 'impersonate');
    if (raw === null) return;

    const text = cleanOutput(raw).trim();
    if (!text) {
        toastr.warning(t('empty'));
        return;
    }

    const el = textarea();
    pushUndo(snapshot());
    replaceRange(0, el.value.length, text);
    setSelection(text.length, text.length);
    afterSuccess(instruction);
}

/** "I've already started": continue the draft from the cursor (a selection is replaced = re-roll). */
async function actContinue(override) {
    const el = textarea();
    if (!el.value.trim()) return actImpersonate(override);

    const s = settings();
    const instruction = currentInstruction(override);
    const { value, start, end } = snapshot();
    const before = value.slice(0, start);
    const after = value.slice(end);

    const prompt = fillTemplate(s.continueTemplate, {
        draft_before: before,
        draft_after: after,
        direction: buildDirection(instruction),
    });

    const raw = await runGeneration(prompt, 'continue');
    if (raw === null) return;

    let generated = cleanOutput(raw).trim();
    generated = removeLeadingOverlap(before, generated);
    generated = removeTrailingOverlap(generated, after);
    if (!generated) {
        toastr.warning(t('empty'));
        return;
    }

    const pre = needsSpace(before, generated) ? ' ' : '';
    const post = needsSpace(generated, after) ? ' ' : '';

    pushUndo({ value, start, end });
    replaceRange(start, end, pre + generated + post);

    const from = start + pre.length;
    const to = from + generated.length;
    if (s.selectResult) setSelection(from, to);
    else setSelection(to, to);
    afterSuccess(instruction);
}

/** "All good except one phrase": regenerate only the selected fragment. */
async function actRewrite(override) {
    const s = settings();
    const { value, start, end } = snapshot();
    const selected = value.slice(start, end);
    const [, lead, core, trail] = selected.match(/^(\s*)([\s\S]*?)(\s*)$/);

    if (!core) {
        toastr.info(t('selectFirst'));
        return;
    }

    const instruction = currentInstruction(override);
    const coreStart = start + lead.length;
    const coreEnd = end - trail.length;
    const before = value.slice(0, coreStart);
    const after = value.slice(coreEnd);

    const prompt = fillTemplate(s.rewriteTemplate, {
        draft_before: before,
        draft_after: after,
        selection: core,
        direction: buildDirection(instruction),
    });

    const raw = await runGeneration(prompt, 'rewrite');
    if (raw === null) return;

    let generated = unwrapQuotes(cleanOutput(raw).trim(), core).trim();
    generated = removeLeadingOverlap(before, generated);
    generated = removeTrailingOverlap(generated, after);
    if (!generated) {
        toastr.warning(t('empty'));
        return;
    }

    pushUndo({ value, start, end });
    replaceRange(coreStart, coreEnd, generated);

    const to = coreStart + generated.length;
    if (s.selectResult) setSelection(coreStart, to);
    else setSelection(to, to);
    afterSuccess(instruction);
}

/** Which action Enter in the instruction field runs. */
function smartAction() {
    const el = textarea();
    if (!el) return 'impersonate';
    if (el.selectionStart !== el.selectionEnd && el.value.slice(el.selectionStart, el.selectionEnd).trim()) return 'rewrite';
    if (el.value.trim()) return 'continue';
    return 'impersonate';
}

const ACTIONS = {
    impersonate: actImpersonate,
    continue: actContinue,
    rewrite: actRewrite,
    undo: () => undo(),
    stop: () => stop(),
};

function runAction(name, override) {
    const fn = ACTIONS[name];
    if (!fn) return;
    Promise.resolve(fn(override)).catch((error) => {
        console.error(LOG, error);
        toastr.error(String(error?.message || error), t('failed'));
    });
}

/* ------------------------------------------------------------------ */
/* Instruction history                                                 */
/* ------------------------------------------------------------------ */

function rememberInstruction(instruction) {
    const s = settings();
    s.history = [instruction, ...s.history.filter((item) => item !== instruction)].slice(0, HISTORY_LIMIT);
    renderHistory();
    save();
}

function renderHistory() {
    const html = settings().history.map((item) => `<option value="${escapeHtml(item)}"></option>`).join('');
    $('#pc_history').html(html);
}

/* ------------------------------------------------------------------ */
/* UI: bar                                                             */
/* ------------------------------------------------------------------ */

function button(action, icon, labelKey, tipKey, extraClass = '') {
    const user = ctx().name1 || 'User';
    const tip = t(tipKey).replaceAll('{{user}}', user);
    return `<div class="pc-btn ${extraClass}" data-action="${action}" title="${escapeHtml(tip)}" role="button" tabindex="0">
        <i class="fa-solid ${icon}"></i><span>${escapeHtml(t(labelKey))}</span>
    </div>`;
}

function renderBar() {
    if (document.getElementById('pc_bar')) return;

    const bar = $(`
        <div id="pc_bar">
            <div class="pc-instruction-wrap">
                <i class="fa-solid fa-masks-theater pc-lead" title="PersonaCue"></i>
                <input id="pc_instruction" class="text_pole" type="text" list="pc_history" autocomplete="off"
                    placeholder="${escapeHtml(t('placeholder'))}" title="${escapeHtml(t('tipInstruction'))}">
                <datalist id="pc_history"></datalist>
                <div id="pc_preset_toggle" class="pc-chip" role="button" tabindex="0"><i class="fa-solid fa-layer-group"></i></div>
                <div id="pc_role_toggle" class="pc-chip pc-role" role="button" tabindex="0"></div>
            </div>
            <div class="pc-buttons">
                ${button('impersonate', 'fa-user-pen', 'impersonate', 'tipImpersonate')}
                ${button('continue', 'fa-i-cursor', 'continue', 'tipContinue')}
                ${button('rewrite', 'fa-arrows-rotate', 'rewrite', 'tipRewrite')}
                ${button('undo', 'fa-rotate-left', 'undo', 'tipUndo', 'pc-icon-only')}
                ${button('stop', 'fa-circle-stop', 'stop', 'tipStop', 'pc-stop pc-icon-only')}
            </div>
        </div>`);

    // Keep the bar right above the input row (below the Quick Reply bar, if any).
    const anchor = $('#nonQRFormItems');
    if (anchor.length) anchor.before(bar);
    else $('#send_form').prepend(bar);

    // Keep focus (and the selection) in the textarea when clicking buttons.
    bar.on('mousedown', '.pc-btn', (e) => e.preventDefault());
    bar.on('click', '.pc-btn', function () {
        if ($(this).hasClass('pc-disabled')) return;
        runAction(String($(this).data('action')));
    });
    bar.on('keydown', '.pc-btn', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            runAction(String($(this).data('action')));
        }
    });

    bar.on('mousedown', '.pc-chip', (e) => e.preventDefault());
    bar.on('click keydown', '#pc_preset_toggle', (e) => {
        if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        setOption('usePreset', !settings().usePreset);
    });
    bar.on('click keydown', '#pc_role_toggle', (e) => {
        if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        setOption('role', ROLES[(ROLES.indexOf(currentRole()) + 1) % ROLES.length]);
    });

    $('#pc_instruction')
        .on('keydown', (e) => {
            if (handleHotkey(e)) return;
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                runAction(smartAction());
            } else if (e.key === 'Escape' && busy) {
                e.preventDefault();
                stop();
            }
        })
        .on('focus', refreshState);

    renderHistory();
    applyVisibility();
    refreshState();
}

function applyVisibility() {
    const s = settings();
    $('#pc_bar').toggleClass('pc-hidden', !s.enabled).toggleClass('pc-compact', !!s.compact);

    const role = currentRole();
    $('#pc_preset_toggle')
        .toggleClass('pc-on', !!s.usePreset)
        .attr('title', t(s.usePreset ? 'presetOn' : 'presetOff'));
    $('#pc_role_toggle')
        .text({ system: 'SYS', user: 'USER', assistant: 'ASST' }[role])
        .toggleClass('pc-warn', role === 'assistant')
        .attr('title', t('roleTip').replace('{{role}}', role));
}

/** Changes an option from the bar and keeps the settings panel in sync. */
function setOption(key, value) {
    settings()[key] = value;
    $(`#pc_settings [data-key="${key}"]`).each(function () {
        if (this.type === 'checkbox') $(this).prop('checked', !!value);
        else $(this).val(value);
    });
    applyVisibility();
    save();
}

function setBusy(action, isBusy) {
    const bar = $('#pc_bar');
    bar.toggleClass('pc-busy', isBusy);
    bar.find('.pc-btn').removeClass('pc-running');
    if (isBusy) bar.find(`.pc-btn[data-action="${action}"]`).addClass('pc-running');
    $('#send_textarea').toggleClass('pc-locked', isBusy);
    refreshState();
}

function refreshState() {
    const bar = $('#pc_bar');
    const el = textarea();
    if (!bar.length || !el) return;

    const hasSelection = el.selectionStart !== el.selectionEnd && el.value.slice(el.selectionStart, el.selectionEnd).trim().length > 0;
    bar.find('[data-action="rewrite"]').toggleClass('pc-disabled', !hasSelection);
    bar.find('[data-action="undo"]').toggleClass('pc-disabled', undoStack.length === 0);

    const smart = smartAction();
    bar.find('.pc-btn').removeClass('pc-default');
    bar.find(`.pc-btn[data-action="${smart}"]`).addClass('pc-default');
}

/* ------------------------------------------------------------------ */
/* Hotkeys                                                             */
/* ------------------------------------------------------------------ */

const HOTKEYS = { KeyI: 'impersonate', KeyC: 'continue', KeyR: 'rewrite', KeyZ: 'undo' };

/** Ctrl+Alt+<key> (layout-independent, uses e.code). Returns true when handled. */
function handleHotkey(e) {
    if (!settings().hotkeys) return false;
    if (!e.ctrlKey || !e.altKey || e.metaKey || e.shiftKey) return false;
    const action = HOTKEYS[e.code];
    if (!action) return false;
    e.preventDefault();
    e.stopPropagation();
    runAction(action);
    return true;
}

/* ------------------------------------------------------------------ */
/* UI: wand menu + settings                                            */
/* ------------------------------------------------------------------ */

function renderWandItem() {
    if (document.getElementById('pc_wand_toggle')) return;
    const item = $(`
        <div id="pc_wand_toggle" class="list-group-item flex-container flexGap5 interactable" tabindex="0" role="listitem">
            <div class="fa-solid fa-masks-theater extensionsMenuExtensionButton"></div>
            <span>${escapeHtml(t('wandToggle'))}</span>
        </div>`);
    item.on('click', () => {
        const s = settings();
        s.enabled = !s.enabled;
        $('#pc_enabled').prop('checked', s.enabled);
        applyVisibility();
        save();
    });
    $('#extensionsMenu').append(item);
}

const TEMPLATE_FIELDS = [
    ['impersonateTemplate', 'sTplImpersonate', 8],
    ['continueTemplate', 'sTplContinue', 12],
    ['rewriteTemplate', 'sTplRewrite', 12],
    ['directionTemplate', 'sTplDirection', 2],
    ['rawSystemTemplate', 'sTplRawSystem', 3],
];

function renderSettings() {
    if (document.getElementById('pc_settings')) return;
    const s = settings();

    const checkbox = (id, key, labelKey) => `
        <label class="checkbox_label" for="${id}">
            <input id="${id}" data-key="${key}" type="checkbox" ${s[key] ? 'checked' : ''}>
            <span>${escapeHtml(t(labelKey))}</span>
        </label>`;

    const templates = TEMPLATE_FIELDS.map(([key, labelKey, rows]) => `
        <div class="pc-template">
            <div class="pc-template-head">
                <b>${escapeHtml(t(labelKey))}</b>
                <div class="menu_button menu_button_icon pc-reset" data-key="${key}" title="${escapeHtml(t('sReset'))}">
                    <i class="fa-solid fa-rotate-left"></i><span>${escapeHtml(t('sReset'))}</span>
                </div>
            </div>
            <textarea class="text_pole textarea_compact pc-template-input" data-key="${key}" rows="${rows}"></textarea>
        </div>`).join('');

    const html = `
        <div id="pc_settings" class="pc-settings">
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b><i class="fa-solid fa-masks-theater"></i> PersonaCue</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content">
                    <b class="pc-section">${escapeHtml(t('sMode'))}</b>
                    ${checkbox('pc_use_preset', 'usePreset', 'sUsePreset')}
                    ${checkbox('pc_raw_wi', 'rawWorldInfo', 'sRawWI')}
                    <label for="pc_role">${escapeHtml(t('sRole'))}</label>
                    <select id="pc_role" class="text_pole" data-key="role">
                        ${ROLES.map((r) => `<option value="${r}" ${currentRole() === r ? 'selected' : ''}>${r}</option>`).join('')}
                    </select>
                    <small class="pc-help">${escapeHtml(t('sRoleHelp'))}</small>
                    <hr>
                    ${checkbox('pc_enabled', 'enabled', 'sEnabled')}
                    ${checkbox('pc_compact', 'compact', 'sCompact')}
                    ${checkbox('pc_hotkeys', 'hotkeys', 'sHotkeys')}
                    ${checkbox('pc_select', 'selectResult', 'sSelect')}
                    ${checkbox('pc_strip', 'stripName', 'sStripName')}
                    ${checkbox('pc_clear', 'clearInstruction', 'sClear')}
                    <label for="pc_length">${escapeHtml(t('sLength'))}</label>
                    <input id="pc_length" class="text_pole" type="number" min="0" step="1" value="${Number(s.responseLength) || 0}">
                    <div class="menu_button menu_button_icon" id="pc_clear_history">
                        <i class="fa-solid fa-broom"></i><span>${escapeHtml(t('sClearHistory'))}</span>
                    </div>
                    <hr>
                    <div class="inline-drawer">
                        <div class="inline-drawer-toggle inline-drawer-header">
                            <b>${escapeHtml(t('sTemplates'))}</b>
                            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                        </div>
                        <div class="inline-drawer-content">
                            <small class="pc-help">${escapeHtml(t('sTplHelp'))}</small>
                            ${templates}
                        </div>
                    </div>
                </div>
            </div>
        </div>`;

    const container = $('#extensions_settings2').length ? $('#extensions_settings2') : $('#extensions_settings');
    container.append(html);

    const root = $('#pc_settings');
    root.find('.pc-template-input').each(function () {
        $(this).val(s[$(this).data('key')]);
    });

    root.on('change', 'input[type="checkbox"]', function () {
        settings()[$(this).data('key')] = $(this).prop('checked');
        applyVisibility();
        refreshState();
        save();
    });
    root.on('change', '#pc_role', function () {
        setOption('role', String($(this).val()));
    });
    root.on('input', '#pc_length', function () {
        const value = Number($(this).val());
        settings().responseLength = Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
        save();
    });
    root.on('input', '.pc-template-input', function () {
        settings()[$(this).data('key')] = String($(this).val());
        save();
    });
    root.on('click', '.pc-reset', function () {
        const key = $(this).data('key');
        settings()[key] = DEFAULT_TEMPLATES[key];
        root.find(`.pc-template-input[data-key="${key}"]`).val(DEFAULT_TEMPLATES[key]);
        save();
    });
    root.on('click', '#pc_clear_history', () => {
        settings().history = [];
        renderHistory();
        save();
        toastr.info(t('historyCleared'));
    });
}

/* ------------------------------------------------------------------ */
/* Slash commands                                                      */
/* ------------------------------------------------------------------ */

function registerSlashCommands() {
    const c = ctx();
    const { SlashCommandParser, SlashCommand, SlashCommandArgument, ARGUMENT_TYPE } = c;
    if (!SlashCommandParser?.addCommandObject || !SlashCommand?.fromProps) return;

    const commands = [
        ['pc-impersonate', 'impersonate', 'Write {{user}}\'s message from scratch (optional instruction as argument).'],
        ['pc-continue', 'continue', 'Continue the input draft from the cursor (optional instruction as argument).'],
        ['pc-rewrite', 'rewrite', 'Rewrite the selected fragment of the input (optional instruction as argument).'],
        ['pc-undo', 'undo', 'Undo the last PersonaCue change in the input.'],
    ];

    for (const [name, action, help] of commands) {
        try {
            SlashCommandParser.addCommandObject(SlashCommand.fromProps({
                name,
                callback: async (_args, value) => {
                    const override = typeof value === 'string' ? value : '';
                    await ACTIONS[action](override);
                    return '';
                },
                unnamedArgumentList: action === 'undo' || !SlashCommandArgument?.fromProps ? [] : [
                    SlashCommandArgument.fromProps({
                        description: 'instruction',
                        typeList: [ARGUMENT_TYPE.STRING],
                        isRequired: false,
                    }),
                ],
                helpString: help,
            }));
        } catch (error) {
            console.warn(LOG, `Failed to register /${name}`, error);
        }
    }
}

/* ------------------------------------------------------------------ */
/* Init                                                                */
/* ------------------------------------------------------------------ */

function bindTextarea() {
    const el = $('#send_textarea');
    el.on('keydown.personacue', (e) => {
        if (handleHotkey(e)) return;
        if (e.key === 'Escape' && busy) stop();
    });
    el.on('select.personacue keyup.personacue mouseup.personacue input.personacue focus.personacue', refreshState);
    document.addEventListener('selectionchange', () => {
        if (document.activeElement === textarea()) refreshState();
    });
}

jQuery(async () => {
    try {
        settings();
        renderSettings();
        renderBar();
        renderWandItem();
        bindTextarea();
        registerSlashCommands();

        const { eventSource, eventTypes, event_types } = ctx();
        const types = eventTypes ?? event_types;
        if (eventSource && types?.CHAT_COMPLETION_PROMPT_READY) {
            eventSource.on(types.CHAT_COMPLETION_PROMPT_READY, onChatCompletionPromptReady);
        }
        if (eventSource && types?.CHAT_CHANGED) {
            eventSource.on(types.CHAT_CHANGED, () => {
                undoStack.length = 0;
                refreshState();
            });
        }
        console.log(LOG, 'loaded');
    } catch (error) {
        console.error(LOG, 'failed to initialize', error);
    }
});
