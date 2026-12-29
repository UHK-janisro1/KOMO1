import {
  createCase,
  transition,
  overdue,
  alertsFor,
  LABELS,
  SOLUTION_LABELS,
  actionsFor,
  ACTION_LABELS,
  ACTION_ROLES,
} from './domain.mjs?v=5';

const $ = s => document.querySelector(s);
const KEY = 'komo1-tv-prototype-v2';
let cases = [];
let selected = null;
let editing = null;
let storageBlocked = false;

const escape = s =>
  String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const date = s => (s ? new Date(s).toLocaleString('cs-CZ') : '—');

function milestones(c) {
  const did = (...acts) => c.history.some(e => acts.includes(e.action));
  const rejected = c.branch === 'REJECTED';
  const noRepair = rejected || c.branch === 'RETURN' || c.branch === 'OTHER';
  const noDiag = rejected || c.branch === 'RETURN';

  return [
    {
      label: rejected ? 'Reklamace zamítnuta před svozem' : 'Schválení a objednání svozu',
      role: 'Hotline',
      status: rejected ? 'warn' : did('schedule') ? 'done' : c.state === 'WAITING' ? 'warn' : 'pending',
    },
    {
      label: did('fixSerial')
        ? 'Převzetí TV a oprava překlepu S/N'
        : did('mismatch')
          ? c.state === 'MISMATCH'
            ? 'Převzetí TV – řeší se nesoulad'
            : 'Převzetí TV a vyřešení nesouladu'
          : 'Převzetí a kontrola shody TV',
      role: 'Opravář',
      status: rejected
        ? 'na'
        : did('match', 'fixSerial') || (did('mismatch') && did('resolve'))
          ? 'done'
          : c.state === 'MISMATCH' || did('receive')
            ? 'warn'
            : 'pending',
    },
    {
      label: 'Zjištění závady a posouzení',
      role: 'Opravář',
      status: noDiag ? 'na' : did('diagnose') ? 'done' : 'pending',
    },
    {
      label: 'Oprava a kontrola funkčnosti úspěšná',
      role: 'Opravář',
      status: noRepair ? 'na' : c.flags.functionOK ? 'done' : did('fail') ? 'warn' : 'pending',
    },
    {
      label: 'Reklamace uzavřena na hotline',
      role: 'Hotline',
      status: c.flags.hotlineClosed ? 'done' : 'pending',
    },
    {
      label: 'Televize předána na sklad',
      role: 'Opravář',
      status: rejected ? 'na' : c.flags.warehouse ? 'done' : 'pending',
    },
  ];
}

function show(message, error = false) {
  $('#message').textContent = message;
  $('#message').className = error ? 'error' : '';
}

try {
  const saved = JSON.parse(localStorage.getItem(KEY) || '[]');
  if (!Array.isArray(saved) || saved.some(c => !c.id || !LABELS[c.state] || !Array.isArray(c.history) || !c.flags)) {
    throw Error('Neplatná struktura');
  }
  cases = saved;
} catch {
  storageBlocked = true;
  show('Uložená data nelze načíst. Použij jiný profil prohlížeče nebo data oprav.', true);
}

function save(next) {
  if (storageBlocked) throw Error('Ukládání je zablokované kvůli neplatným původním datům.');
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
    cases = next;
  } catch {
    throw Error('Data se nepodařilo uložit. Stav zůstal beze změny.');
  }
}

function download(name, data) {
  const u = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 1000);
}

function render() {
  const role = $('#role').value;
  const query = $('#search').value.trim().toLowerCase();
  const filter = $('#filter').value;

  const visible = cases
    .filter(c => [c.id, c.model, c.serial, c.contact].some(x => String(x || '').toLowerCase().includes(query)))
    .filter(c => {
      if (filter === 'all') return true;
      if (filter === 'open') return c.state !== 'CLOSED';
      if (filter === 'closed') return c.state === 'CLOSED';
      if (filter === 'overdue') return overdue(c);
      if (filter === 'alerts') return alertsFor(c, role).length > 0;
      return true;
    });

  const overdueCount = cases.filter(c => overdue(c)).length;
  const alertCount = cases.filter(c => alertsFor(c, role).length > 0).length;
  $('#summary').textContent = `${cases.length} případů celkem · ${alertCount} upozornění pro roli ${role === 'hotline' ? 'Hotline' : 'Opravář'} · ${overdueCount} po termínu`;

  $('#list').innerHTML =
    visible
      .map(c => {
        const myAlerts = alertsFor(c, role);
        const late = overdue(c);
        return `<button class="record ${c.id === selected ? 'active' : ''}" data-id="${escape(c.id)}">
          <strong>${escape(c.model)} (${escape(c.serial)})</strong>
          <span>${escape(c.id.slice(0, 18))} · ${escape(LABELS[c.state])}</span>
          <span>${escape(c.contact)}</span>
          ${late ? '<span class="late">Po termínu (svoz / podklady)</span>' : ''}
          ${!late && myAlerts.length ? `<span class="late">${escape(myAlerts[0])}</span>` : ''}
        </button>`;
      })
      .join('') || '<p class="hint">Žádný případ neodpovídá filtru.</p>';

  $('#list')
    .querySelectorAll('button')
    .forEach(b => {
      b.onclick = () => {
        selected = b.dataset.id;
        render();
      };
    });

  const c = cases.find(x => x.id === selected);
  if (!c) {
    $('#detail').innerHTML = '<h2>Vyber reklamaci</h2><p>Otevři případ nebo založ nový.</p>';
    return;
  }

  const myAlerts = alertsFor(c, role);
  const dueText = c.waiting?.due
    ? `Podklady do ${date(c.waiting.due)}`
    : c.pickupDue
      ? `Svoz do ${date(c.pickupDue)}`
      : '—';

  $('#detail').innerHTML = `
    <div class="sectionhead"><h2>${escape(c.model)}</h2><button id="exportCase">Export JSON</button></div>
    <p class="state">${escape(LABELS[c.state])}</p>
    ${myAlerts.map(a => `<div class="waiting"><b>Upozornění systému:</b> ${escape(a)}</div>`).join('')}
    <dl class="kv">
      <dt>Číslo případu</dt><dd>${escape(c.id)}</dd>
      <dt>Kontakt</dt><dd>${escape(c.contact)}</dd>
      <dt>Sériové číslo</dt><dd>${escape(c.serial)}</dd>
      <dt>Závada</dt><dd>${escape(c.fault)}</dd>
      <dt>Volba předem</dt><dd>${escape(SOLUTION_LABELS[c.preferredSolution] || 'Vrácení peněz')}${c.exchangeUnavailable ? ' · výměna nedostupná' : ''}</dd>
      <dt>Hlídání lhůty</dt><dd>${dueText}</dd>
      <dt>Diagnostika</dt><dd>${escape(c.diagnosis || 'Zatím nezapsaná')}</dd>
      <dt>Dohoda / výstup</dt><dd>${escape(c.agreement || c.shipping || c.rejection || 'Zatím neurčeno')}</dd>
      <dt>Vytvořeno</dt><dd>${date(c.created)}</dd>
    </dl>
    <h3>Průběh procesu</h3>
    <ul class="flags">
      ${milestones(c)
        .map(
          m => `<li class="step ${m.status}">
            <span class="mark">${m.status === 'done' ? '✓' : m.status === 'warn' ? '!' : m.status === 'na' ? '—' : '○'}</span>
            <span class="steptext">${escape(m.label)}</span>
            <span class="roletag ${m.role === 'Hotline' ? 'hotline' : 'opravar'}">${m.role}</span>
          </li>`,
        )
        .join('')}
    </ul>
    ${
      c.state !== 'CLOSED'
        ? `<form id="actionForm" class="actionform">
            <label>Další krok<select id="action">${actionsFor(c).map(a => `<option value="${a}">${ACTION_LABELS[a]} (${ACTION_ROLES[a] === 'hotline' ? 'Hotline' : 'Opravář'})</option>`).join('')}</select></label>
            <div id="actionFields"></div>
            <button class="primary" type="submit">Provést krok</button>
            <p class="hint">Kroky hlídají oprávnění rolí (Hotline / Opravář). Fyzickou práci potvrzuje člověk.</p>
          </form>`
        : '<p>Reklamace je uzavřená. Historie zůstává dostupná.</p>'
    }
    <h3>Historie případu</h3>
    <ol class="history">
      ${[...c.history]
        .reverse()
        .map(e => `<li><b>${escape(ACTION_LABELS[e.action] || 'Založení')}</b><br>${escape(e.note)}<br><time>${date(e.at)} · ${e.role === 'hotline' ? 'Hotline' : 'Opravář'}</time></li>`)
        .join('')}
    </ol>`;

  $('#exportCase').onclick = () => download(c.id + '.json', c);
  if ($('#action')) {
    $('#action').onchange = actionFields;
    actionFields();
    $('#actionForm').onsubmit = perform;
  }
}

function actionFields() {
  const action = $('#action').value;
  if (action === 'edit') {
    $('#actionFields').innerHTML = '<p class="hint">Po potvrzení se otevře formulář vstupních údajů.</p>';
    return;
  }
  let s = '';
  const noteActions = ['resume', 'reject', 'schedule', 'mismatch', 'resolve', 'diagnose', 'fail', 'agreeSending', 'agreeOther'];
  if (noteActions.includes(action)) {
    s += '<label>Popis nebo poznámka<textarea name="note" required maxlength="2000"></textarea></label>';
  }
  if (action === 'fixSerial') {
    s += '<label>Opravené sériové číslo (S/N)<input name="serial" required maxlength="2000" placeholder="např. SN-2026-0099"></label><p class="hint">Použije opravář sám jen při jasném překlepu u stejného modelu.</p>';
  }
  if (action === 'requestMore') {
    s += '<label>Co je potřeba doplnit<textarea name="reason" required maxlength="2000"></textarea></label><label>Termín doplnění<input name="due" type="datetime-local" required></label>';
  }
  if (action === 'schedule') {
    s += '<label>Lhůta svozu (nepovinné, výchozí +4 pracovní dny)<input name="due" type="datetime-local"></label>';
  }
  if (action === 'otherChoice') {
    const current = cases.find(x => x.id === selected);
    if (current?.preferredSolution === 'EXCHANGE') {
      s += '<label class="check"><input name="exchangeUnavailable" type="checkbox">Náhradní kus na výměnu není dostupný (nutná domluva na hotline)</label>';
    } else {
      s += '<p class="hint">Zákazník si předem vybral vrácení peněz – uzavření a předání na sklad poběží souběžně.</p>';
    }
  }
  if (action === 'resolve') {
    s += '<label>Výsledek domluvy<select name="choice"><option value="continue">Pokračovat v diagnostice</option><option value="return">Vrátit bez opravy</option><option value="other">Jiné řešení</option></select></label>';
  }
  if (action === 'close') {
    s += '<p class="hint">Hotline vyřídí a uzavře případ; u běžné větve se opraváři zobrazí pokyn k předání na sklad.</p>';
  }
  $('#actionFields').innerHTML = s;
}

function perform(e) {
  e.preventDefault();
  const c = cases.find(x => x.id === selected);
  const action = $('#action').value;
  if (action === 'edit') {
    openForm(c);
    return;
  }
  try {
    const fd = new FormData(e.target);
    const payload = Object.fromEntries(fd);
    if (e.target.elements.exchangeUnavailable) {
      payload.exchangeUnavailable = e.target.elements.exchangeUnavailable.checked;
    }
    if (payload.due) {
      payload.due = new Date(payload.due).toISOString();
    } else {
      delete payload.due;
    }
    const next = transition(c, action, payload, $('#role').value);
    save(cases.map(x => (x.id === next.id ? next : x)));
    show('Krok byl uložen.');
    render();
  } catch (error) {
    show(error.message, true);
  }
}

function openForm(c = null) {
  editing = c?.id || null;
  $('#caseForm').reset();
  $('#formTitle').textContent = c ? 'Úprava vstupních údajů' : 'Nová reklamace';
  $('#formError').textContent = '';
  if (c) {
    for (const k of ['contact', 'model', 'serial', 'fault', 'preferredSolution']) {
      $('#caseForm').elements[k].value = c[k];
    }
    $('#caseForm').elements.documentConfirmed.checked = c.documentConfirmed;
  }
  $('#dialog').showModal();
}

$('#new').onclick = () => openForm();
$('#cancel').onclick = () => $('#dialog').close();
$('#search').oninput = render;
$('#filter').onchange = render;
$('#role').onchange = render;

$('#caseForm').onsubmit = e => {
  e.preventDefault();
  try {
    if ($('#role').value !== 'hotline') throw Error('Založení a úpravu provádí Hotline.');
    const input = Object.fromEntries(new FormData(e.target));
    input.documentConfirmed = e.target.elements.documentConfirmed.checked;
    const c = editing
      ? transition(cases.find(x => x.id === editing), 'edit', input, 'hotline')
      : createCase(input);
    save(editing ? cases.map(x => (x.id === c.id ? c : x)) : [...cases, c]);
    selected = c.id;
    $('#dialog').close();
    show('Reklamace byla uložena.');
    render();
  } catch (error) {
    $('#formError').textContent = error.message;
  }
};

$('#exportAll').onclick = () => download('komo1-reklamace-export.json', cases);

function demoCase(id, extra = {}) {
  return createCase(
    {
      contact: 'ukazka@example.invalid',
      model: 'Demo TV ' + id,
      serial: 'SN-' + id,
      fault: 'Modelový popis závady.',
      preferredSolution: 'REFUND',
      documentConfirmed: true,
      ...extra,
    },
    { id: 'DEMO-' + id, now: new Date(Date.now() - 6 * 86400000).toISOString() },
  );
}

function advance(c, list) {
  for (const [a, p, r] of list) {
    c = transition(c, a, p || {}, r || 'hotline', new Date(Date.now() - 5 * 86400000).toISOString());
  }
  return c;
}

$('#seed').onclick = () => {
  try {
    const c1 = advance(demoCase('NESOULAD'), [
      ['accept'],
      ['schedule', { note: 'Svoz PPL' }],
      ['receive', {}, 'opravar'],
    ]);
    const c2 = transition(
      advance(demoCase('SVOZ'), [['accept']]),
      'schedule',
      { note: 'Svoz objednán před 6 dny', due: new Date(Date.now() - 86400000).toISOString() },
      'hotline',
    );
    const c3 = advance(demoCase('PREDEM', { preferredSolution: 'REFUND' }), [
      ['accept'],
      ['schedule', { note: 'Svoz PPL' }],
      ['receive', {}, 'opravar'],
      ['match', {}, 'opravar'],
      ['diagnose', { note: 'Vadný panel (neopravitelné)' }, 'opravar'],
      ['otherChoice', {}, 'opravar'],
    ]);
    const c4 = advance(demoCase('OPRAVA'), [
      ['accept'],
      ['schedule', { note: 'Svoz PPL' }],
      ['receive', {}, 'opravar'],
      ['match', {}, 'opravar'],
      ['diagnose', { note: 'Vadný napájecí zdroj' }, 'opravar'],
      ['repairChoice', {}, 'opravar'],
      ['repaired', {}, 'opravar'],
      ['pass', {}, 'opravar'],
    ]);

    const fresh = [c1, c2, c3, c4].filter(c => !cases.some(x => x.id === c.id));
    save([...cases, ...fresh]);
    selected = c1.id;
    show(fresh.length ? 'Načteny ukázkové případy podle Ú4 a Ú5.' : 'Ukázkové případy už v přehledu jsou.');
    render();
  } catch (error) {
    show(error.message, true);
  }
};

render();
