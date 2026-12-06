import { safeExternalUrl } from './discovery-model.js';
import { createOutreachDraftController } from './outreach-controller.js';
import { createWorkflowSteps } from './workflow-steps.js';

const modeLabels = { fixture: '固定样本演示', local_template: '本地模板生成', openai: 'AI 辅助策略选择' };
const originLabels = { fixture: '固定样本', live: '实际采集', user: '供应商输入' };

function node(tag, text) {
  const item = document.createElement(tag);
  if (text) item.textContent = text;
  return item;
}

function renderStrategy(container, draft) {
  const references = new Map((draft.evidenceReferences ?? []).map((record) => [record.id, record]));
  const blocks = [];
  function sourceDisclosure(label, ids) {
    const details = node('details');
    details.className = 'outreach-references';
    details.append(node('summary', label + '（' + ids.length + '）'));
    const records = node('ul');
    for (const id of ids) {
      const record = references.get(id);
      const entry = node('li');
      const href = safeExternalUrl(record.sourceUrl);
      const title = node(href ? 'a' : 'strong', record.title || record.sourceType || id);
      if (href) {
        title.href = href;
        title.target = '_blank';
        title.rel = 'noopener noreferrer';
      }
      const display = (text) => text || '未知';
      const source = [originLabels[record.origin], record.sourceType, record.provider].filter(Boolean).join(' · ');
      entry.append(title, node('small', source), node('small', '证据 ' + id + ' · 原记录 ' + display(record.sourceRecordId)),
        node('small', '采集 ' + display(record.retrievedAt) + ' · 发布 ' + display(record.publishedAt) + ' · 事件 ' + display(record.eventAt)));
      records.append(entry);
    }
    details.append(records);
    return details;
  }

  const content = (title, text) => {
    if (typeof text === 'string' && text) blocks.push(node('h5', title), node('p', text));
  };
  function entryList(values) {
    const items = node('ul');
    items.append(...values.map((item) => {
      const entry = node('li', typeof item === 'string' ? item : item.text);
      const ids = item?.evidenceIds?.filter((id) => references.has(id));
      if (ids?.length) entry.append(sourceDisclosure('该理由的来源', ids));
      return entry;
    }));
    return items;
  }
  function list(title, values = [], label) {
    if (!values.length) return;
    const visible = label ? values.slice(0, 2) : values;
    blocks.push(node('h5', title), entryList(visible));
    if (visible.length < values.length) {
      const details = node('details');
      details.className = 'outreach-references';
      details.append(node('summary', label), entryList(values.slice(visible.length)));
      blocks.push(details);
    }
  }
  content('企业摘要', draft.companySummary);
  list('为什么联系这家企业', draft.fitReasons, '查看更多匹配依据');
  content('推荐沟通切入点', draft.recommendedApproach);
  content('建议沟通内容', draft.suggestedOffering);
  list('需要向客户确认的问题', draft.informationGaps, '查看其他准备事项');
  list('下一步', draft.nextActions);
  if (references.size) blocks.push(sourceDisclosure('全部策略依据', [...references.keys()]));
  container.replaceChildren(...blocks);
}

export function createOutreachPanel({ request, onClose }) {
  const panel = document.querySelector('#outreach-template').content.firstElementChild.cloneNode(true);
  panel.prepend(createWorkflowSteps('outreach'));
  const find = (selector) => panel.querySelector(selector);
  const form = find('[data-outreach-form]');
  const subject = find('[data-outreach-subject]');
  const body = find('[data-outreach-body]');
  const statusLine = find('[data-outreach-status]');
  const copyStatus = find('[data-outreach-copy-status]');
  const copyActions = find('.outreach-copy-actions');
  const copyButtons = [...copyActions.querySelectorAll('[data-outreach-copy]')];
  const setCopyBusy = (busy) => copyButtons.forEach((button) => { button.disabled = busy; });
  const generate = find('[data-outreach-generate]');
  let verified = false;
  let renderedDraft = null;
  let copyRevision = 0;

  const controller = createOutreachDraftController({ request, onChange: render });

  function render({ status, draft, error }) {
    generate.disabled = !verified || status === 'loading';
    generate.textContent = status === 'loading' ? '正在生成草稿…' : draft ? '重新生成' : '生成策略和草稿';
    find('[data-outreach-result]').hidden = !draft;
    statusLine.textContent = status === 'loading' ? '正在准备开发策略与英文草稿。'
      : status === 'failed' ? '生成失败。' + error : status === 'ready' ? '草稿已生成，可编辑和复制。' : '';
    if (renderedDraft === draft) return;
    copyRevision++;
    setCopyBusy(false);
    copyStatus.textContent = '';
    renderedDraft = draft;
    subject.value = draft?.emailDraft.subject ?? '';
    body.value = draft?.emailDraft.body ?? '';
    const mode = find('[data-outreach-mode]');
    mode.textContent = draft ? modeLabels[draft.generationMode] : '';
    mode.dataset.generationMode = draft?.generationMode ?? '';
    if (draft) renderStrategy(find('[data-outreach-strategy]'), draft);
    else find('[data-outreach-strategy]').replaceChildren();
  }

  function close() {
    copyRevision++;
    verified = false;
    panel.hidden = true;
    panel.remove();
    controller.select(null);
    form.reset();
    find('.outreach-supplier').open = false;
    find('[data-outreach-company]').textContent = '';
    statusLine.textContent = '';
  }

  function mount(slot) {
    if (slot && panel.parentElement !== slot) slot.append(panel);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!verified) return;
    const fields = [...new FormData(form)].map(([key, value]) => [key, value.trim()]).filter(([, value]) => value);
    controller.generate(Object.fromEntries(fields));
  });
  find('[data-outreach-close]').addEventListener('click', onClose);
  copyActions.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-outreach-copy]');
    if (!button || !verified || !renderedDraft || button.disabled) return;
    const part = button.dataset.outreachCopy;
    const manual = part === 'subject' ? subject : body;
    const text = part === 'full' ? [subject.value, body.value].join('\n\n') : manual.value;
    const copied = { subject: '主题', body: '正文', full: '完整邮件' }[part];
    const version = ++copyRevision;
    setCopyBusy(true);
    try {
      await navigator.clipboard.writeText(text);
      if (version === copyRevision) copyStatus.textContent = '已复制当前' + copied + '。';
    } catch {
      if (version !== copyRevision) return;
      manual.focus();
      manual.select();
      copyStatus.textContent = part === 'full' ? '剪贴板不可用。已选中正文，请分开复制主题和正文。'
        : '剪贴板不可用。已选中' + copied + '，可手动复制。';
    } finally {
      if (version === copyRevision) setCopyBusy(false);
    }
  });

  return {
    open(slot, companyName) {
      close();
      mount(slot);
      form.hidden = true;
      generate.disabled = true;
      panel.hidden = false;
      find('[data-outreach-company]').textContent = companyName ?? '';
      statusLine.textContent = '正在核对保存的档案…';
      panel.focus();
    },
    activate(context) {
      verified = true;
      form.hidden = false;
      find('[data-outreach-company]').textContent = context.companyName ?? '';
      controller.select(context);
    },
    fail(message) {
      statusLine.textContent = message;
    },
    mount,
    close
  };
}
