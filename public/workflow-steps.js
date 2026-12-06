const steps = [
  ['market', '市场分析'],
  ['discovery', '潜客发现'],
  ['dossier', '企业研究'],
  ['outreach', '客户开发']
];

export function createWorkflowSteps(current) {
  const list = document.createElement('ol');
  list.className = 'workflow-steps';
  list.setAttribute('aria-label', '客户开发流程');
  for (const [step, label] of steps) {
    const item = document.createElement('li');
    item.textContent = label;
    if (step === current) item.setAttribute('aria-current', 'step');
    list.append(item);
  }
  return list;
}
