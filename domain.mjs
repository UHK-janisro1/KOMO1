// Doménová logika školního prototypu podle Ú4 TO-BE a Ú5 zadání.
export const LABELS = Object.freeze({
  REVIEW: 'Kontrola údajů a dokladů',
  WAITING: 'Čekání na podklady',
  APPROVED: 'Potvrzeno před svozem',
  PICKUP: 'Objednaný svoz TV',
  RECEIVED: 'Převzato na dílně',
  MISMATCH: 'Nesoulad při příjmu',
  DIAGNOSIS: 'Zjištění závady',
  ASSESSMENT: 'Posouzení způsobu opravy',
  REPAIR: 'Oprava televize',
  CHECK: 'Kontrola funkčnosti',
  SEND_AGREEMENT: 'Domluva odeslání',
  OTHER_AGREEMENT: 'Dohoda jiného řešení',
  READY_CLOSE: 'K uzavření na hotline',
  WAIT_WAREHOUSE: 'K předání na sklad',
  OTHER_PARALLEL: 'Souběžně: uzavření a sklad',
  REJECTED: 'Zamítnuto před svozem',
  CLOSED: 'Reklamace uzavřena',
});

export const SOLUTION_LABELS = Object.freeze({
  REFUND: 'Vrácení peněz',
  EXCHANGE: 'Výměna za jiný kus',
});

export class RuleError extends Error {}
const fail = message => { throw new RuleError(message); };
const text = (value, name) => {
  if (typeof value !== 'string' || !value.trim()) fail(`Doplň pole: ${name}.`);
  return value.trim();
};
const requireState = (c, ...states) => {
  if (!states.includes(c.state)) fail('Tento krok v aktuálním stavu není povolen.');
};
const requireRole = (role, allowed) => {
  if (role !== allowed) fail(`Tento krok provádí ${allowed === 'hotline' ? 'Hotline' : 'Opravář'}.`);
};
const iso = value => {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) fail('Neplatné datum nebo čas.');
  return d.toISOString();
};

export function addBusinessDays(isoDate, days = 4) {
  const d = new Date(iso(isoDate));
  let left = days;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) left -= 1;
  }
  return d.toISOString();
}

export function validateInput(input) {
  for (const [key, label] of [
    ['contact', 'Kontakt zákazníka'],
    ['model', 'Model televize'],
    ['serial', 'Sériové číslo'],
    ['fault', 'Popis závady'],
  ]) {
    text(input[key], label);
  }
  if (input.documentConfirmed !== true) fail('Potvrď, že je doklad k reklamaci doložen.');
  for (const key of ['contact', 'model', 'serial', 'fault']) {
    if (input[key].trim().length > 2000) fail('Zadaný text je příliš dlouhý.');
  }
  const sol = input.preferredSolution || 'REFUND';
  if (!SOLUTION_LABELS[sol]) fail('Vyber předběžnou volbu řešení (vrácení peněz nebo výměna).');
}

export function isPredefinedOther(c) {
  return c.exchangeUnavailable !== true;
}

export function createCase(input, { id = globalThis.crypto.randomUUID(), now = new Date().toISOString() } = {}) {
  validateInput(input);
  now = iso(now);
  const preferredSolution = input.preferredSolution || 'REFUND';
  return {
    id: 'TV-' + id,
    contact: input.contact.trim(),
    model: input.model.trim(),
    serial: input.serial.trim(),
    fault: input.fault.trim(),
    documentConfirmed: true,
    preferredSolution,
    exchangeUnavailable: false,
    state: 'REVIEW',
    branch: null,
    created: now,
    updated: now,
    waiting: null,
    pickupDue: null,
    diagnosis: '',
    mismatchNote: '',
    agreement: '',
    rejection: '',
    shipping: '',
    flags: {
      functionOK: false,
      hotlineClosed: false,
      warehouse: false,
      mismatchResolved: false,
    },
    history: [
      {
        at: now,
        role: 'hotline',
        action: 'create',
        note: `Založena reklamace (${SOLUTION_LABELS[preferredSolution]})`,
        state: 'REVIEW',
      },
    ],
  };
}

// T02a (podklady) i T02b (svoz nad 4 pracovní dny)
export function overdue(c, now = new Date().toISOString()) {
  const nowMs = new Date(iso(now)).getTime();
  if (c.state === 'WAITING' && c.waiting?.due) {
    return new Date(c.waiting.due).getTime() < nowMs;
  }
  if (c.state === 'PICKUP' && c.pickupDue) {
    return new Date(c.pickupDue).getTime() < nowMs;
  }
  return false;
}

// Upozornění dráhy Informační systém pro konkrétní roli
export function alertsFor(c, role, now = new Date().toISOString()) {
  const alerts = [];
  if (role === 'hotline') {
    if (c.state === 'WAITING' && overdue(c, now)) {
      alerts.push('Po termínu: zákazník nedodal podklady v termínu (T02a).');
    }
    if (c.state === 'PICKUP' && overdue(c, now)) {
      alerts.push('Po termínu: svoz televize přesáhl 4 pracovní dny (T02b).');
    }
    if (c.state === 'MISMATCH') {
      alerts.push(`Upozornění dílny: nesoulad k vyřešení se zákazníkem (${c.mismatchNote}).`);
    }
    if (c.state === 'SEND_AGREEMENT') {
      alerts.push(
        c.branch === 'REPAIR'
          ? 'Oprava dokončena a funkčnost ověřena: domluv se zákazníkem odeslání televize.'
          : 'Vrácení bez opravy: domluv se zákazníkem odeslání televize.',
      );
    }
    if (c.state === 'OTHER_AGREEMENT') {
      alerts.push('Upozornění dílny: televizi neopravíme a zvolená výměna není dostupná, nutno domluvit jiné řešení.');
    }
    if (c.state === 'OTHER_PARALLEL' && !c.flags.hotlineClosed) {
      const reason = SOLUTION_LABELS[c.preferredSolution] || 'vrácení peněz';
      alerts.push(`Řešení jasné předem (${reason}): vyřiď a uzavři reklamaci souběžně.`);
    }
  }
  if (role === 'opravar') {
    if (c.state === 'DIAGNOSIS' && c.flags.mismatchResolved) {
      alerts.push('Výsledek z hotline: pokračuj v diagnostice televize.');
    }
    if (c.state === 'WAIT_WAREHOUSE') {
      alerts.push('Pokyn po uzavření: předej televizi na sklad.');
    }
    if (c.state === 'OTHER_PARALLEL' && !c.flags.warehouse) {
      alerts.push('Řešení jasné předem: neopravitelnou televizi můžeš rovnou předat na sklad.');
    }
  }
  return alerts;
}

export function canClose(c) {
  if (!['REJECTED', 'READY_CLOSE', 'OTHER_PARALLEL'].includes(c.state)) {
    return 'Nejdřív dokonči předchozí kroky vybrané větve.';
  }
  if (c.state === 'REJECTED' && !c.rejection) {
    return 'Chybí důvod zamítnutí reklamace.';
  }
  if (c.state === 'READY_CLOSE') {
    if (c.branch === 'REPAIR' && (!c.flags.functionOK || !c.diagnosis || !c.shipping)) {
      return 'Chybí diagnostika, úspěšná kontrola funkčnosti nebo domluva odeslání.';
    }
    if (c.branch === 'RETURN' && !c.shipping) {
      return 'Chybí domluva odeslání televize.';
    }
    if (c.branch === 'OTHER' && !c.agreement) {
      return 'Chybí zapsaná dohoda se zákazníkem.';
    }
  }
  return null;
}

export function transition(original, action, payload = {}, role = 'hotline', now = new Date().toISOString()) {
  if (!['hotline', 'opravar'].includes(role)) fail('Neznámá role.');
  if (original.state === 'CLOSED') fail('Uzavřený případ už nelze měnit.');
  const c = structuredClone(original);
  now = iso(now);
  let note = '';

  switch (action) {
    case 'edit': {
      requireState(c, 'REVIEW', 'WAITING');
      requireRole(role, 'hotline');
      validateInput(payload);
      for (const key of ['contact', 'model', 'serial', 'fault']) c[key] = payload[key].trim();
      c.preferredSolution = payload.preferredSolution || c.preferredSolution;
      note = 'Úprava vstupních údajů';
      break;
    }
    case 'requestMore': {
      requireState(c, 'REVIEW');
      requireRole(role, 'hotline');
      note = text(payload.reason, 'Co je potřeba doplnit');
      c.waiting = { reason: note, owner: 'hotline', due: iso(payload.due), resumeState: 'REVIEW' };
      c.state = 'WAITING';
      break;
    }
    case 'resume': {
      requireState(c, 'WAITING');
      requireRole(role, 'hotline');
      note = text(payload.note, 'Doplněné podklady');
      c.state = c.waiting.resumeState;
      c.waiting = null;
      break;
    }
    case 'accept': {
      requireState(c, 'REVIEW');
      requireRole(role, 'hotline');
      c.state = 'APPROVED';
      note = 'Požadavek schválen a potvrzen zákazníkovi';
      break;
    }
    case 'reject': {
      requireState(c, 'REVIEW');
      requireRole(role, 'hotline');
      c.rejection = text(payload.note, 'Důvod zamítnutí');
      c.branch = 'REJECTED';
      c.state = 'REJECTED';
      note = c.rejection;
      break;
    }
    case 'schedule': {
      requireState(c, 'APPROVED');
      requireRole(role, 'hotline');
      note = text(payload.note, 'Objednávka svozu u dopravce');
      c.pickupDue = payload.due ? iso(payload.due) : addBusinessDays(now, 4);
      c.state = 'PICKUP';
      break;
    }
    case 'receive': {
      requireState(c, 'PICKUP');
      requireRole(role, 'opravar');
      c.pickupDue = null;
      c.state = 'RECEIVED';
      note = 'TV převzata od dopravce na dílnu';
      break;
    }
    case 'match': {
      requireState(c, 'RECEIVED');
      requireRole(role, 'opravar');
      c.state = 'DIAGNOSIS';
      note = 'TV odpovídá požadavku';
      break;
    }
    case 'fixSerial': {
      requireState(c, 'RECEIVED');
      requireRole(role, 'opravar');
      const corrected = text(payload.serial, 'Opravené sériové číslo');
      if (corrected === c.serial) fail('Zadej opravené sériové číslo.');
      const oldSerial = c.serial;
      c.serial = corrected;
      c.state = 'DIAGNOSIS';
      note = `Opravář sám upravil překlep v S/N (${oldSerial} -> ${corrected})`;
      break;
    }
    case 'mismatch': {
      requireState(c, 'RECEIVED');
      requireRole(role, 'opravar');
      note = text(payload.note, 'Popis nesouladu');
      c.mismatchNote = note;
      c.state = 'MISMATCH';
      break;
    }
    case 'resolve': {
      requireState(c, 'MISMATCH');
      requireRole(role, 'hotline');
      note = text(payload.note, 'Výsledek domluvy se zákazníkem');
      if (payload.choice === 'continue') {
        c.flags.mismatchResolved = true;
        c.state = 'DIAGNOSIS';
      } else if (payload.choice === 'return') {
        c.branch = 'RETURN';
        c.state = 'SEND_AGREEMENT';
      } else if (payload.choice === 'other') {
        c.branch = 'OTHER';
        if (isPredefinedOther(c)) {
          c.state = 'OTHER_PARALLEL';
          c.agreement = note;
        } else {
          c.state = 'OTHER_AGREEMENT';
        }
      } else {
        fail('Vyber výsledek řešení nesouladu.');
      }
      break;
    }
    case 'diagnose': {
      requireState(c, 'DIAGNOSIS');
      requireRole(role, 'opravar');
      c.diagnosis = text(payload.note, 'Zjištěná závada');
      c.state = 'ASSESSMENT';
      note = c.diagnosis;
      break;
    }
    case 'repairChoice': {
      requireState(c, 'ASSESSMENT');
      requireRole(role, 'opravar');
      c.branch = 'REPAIR';
      c.state = 'REPAIR';
      note = 'Zvolena oprava televize';
      break;
    }
    case 'otherChoice': {
      requireState(c, 'ASSESSMENT');
      requireRole(role, 'opravar');
      c.branch = 'OTHER';
      c.exchangeUnavailable = c.preferredSolution === 'EXCHANGE' && Boolean(payload.exchangeUnavailable);
      if (isPredefinedOther(c)) {
        c.state = 'OTHER_PARALLEL';
        c.agreement = `Řešení vybrané předem: ${SOLUTION_LABELS[c.preferredSolution]}`;
        note = `Neopravitelné (${c.agreement}) - souběžně uzavření i sklad`;
      } else {
        c.state = 'OTHER_AGREEMENT';
        note = 'Neopravitelné, náhradní kus na výměnu není dostupný - upozorněna hotline k domluvě jiného řešení';
      }
      break;
    }
    case 'repaired': {
      requireState(c, 'REPAIR');
      requireRole(role, 'opravar');
      c.state = 'CHECK';
      c.flags.functionOK = false;
      note = 'Televize opravena';
      break;
    }
    case 'pass': {
      requireState(c, 'CHECK');
      requireRole(role, 'opravar');
      c.flags.functionOK = true;
      c.state = 'SEND_AGREEMENT';
      note = 'Kontrola funkčnosti úspěšná';
      break;
    }
    case 'fail': {
      requireState(c, 'CHECK');
      requireRole(role, 'opravar');
      note = text(payload.note, 'Výsledek neúspěšné kontroly');
      c.flags.functionOK = false;
      c.state = 'ASSESSMENT';
      break;
    }
    case 'agreeSending': {
      requireState(c, 'SEND_AGREEMENT');
      requireRole(role, 'hotline');
      c.shipping = text(payload.note, 'Způsob a termín odeslání');
      c.state = 'READY_CLOSE';
      note = c.shipping;
      break;
    }
    case 'agreeOther': {
      requireState(c, 'OTHER_AGREEMENT');
      requireRole(role, 'hotline');
      c.agreement = text(payload.note, 'Dohodnuté jiné řešení');
      c.state = 'READY_CLOSE';
      note = c.agreement;
      break;
    }
    case 'close': {
      requireRole(role, 'hotline');
      const err = canClose(c);
      if (err) fail(err);
      c.flags.hotlineClosed = true;
      if (c.state === 'REJECTED') {
        c.state = 'CLOSED';
        note = 'Zamítnutá reklamace uzavřena';
      } else if (c.state === 'READY_CLOSE') {
        c.state = 'WAIT_WAREHOUSE';
        note = 'Reklamace uzavřena na hotline - zobrazen pokyn opraváři na sklad';
      } else if (c.state === 'OTHER_PARALLEL') {
        if (c.flags.hotlineClosed && c.flags.warehouse) {
          c.state = 'CLOSED';
          note = 'Vyřízeno a uzavřeno (souběžné předání na sklad už proběhlo)';
        } else {
          note = 'Hotline vyřídila a uzavřela reklamaci (čeká na souběžné předání na sklad)';
        }
      }
      break;
    }
    case 'warehouse': {
      requireState(c, 'WAIT_WAREHOUSE', 'OTHER_PARALLEL');
      requireRole(role, 'opravar');
      if (c.flags.warehouse) fail('Předání televize na sklad už je potvrzené.');
      c.flags.warehouse = true;
      if (c.state === 'WAIT_WAREHOUSE') {
        c.state = 'CLOSED';
        note = 'Televize předána na sklad po uzavření';
      } else if (c.flags.hotlineClosed) {
        c.state = 'CLOSED';
        note = 'Neopravitelná televize předána na sklad, případ dokončen';
      } else {
        note = 'Neopravitelná televize předána na sklad souběžně';
      }
      break;
    }
    default:
      fail('Neznámá akce.');
  }

  c.updated = now;
  c.history.push({ at: now, role, action, note, state: c.state });
  return c;
}

export function actionsFor(c) {
  const map = {
    REVIEW: ['accept', 'reject', 'requestMore', 'edit'],
    WAITING: ['resume', 'edit'],
    APPROVED: ['schedule'],
    PICKUP: ['receive'],
    RECEIVED: ['match', 'fixSerial', 'mismatch'],
    MISMATCH: ['resolve'],
    DIAGNOSIS: ['diagnose'],
    ASSESSMENT: ['repairChoice', 'otherChoice'],
    REPAIR: ['repaired'],
    CHECK: ['pass', 'fail'],
    SEND_AGREEMENT: ['agreeSending'],
    OTHER_AGREEMENT: ['agreeOther'],
    READY_CLOSE: ['close'],
    WAIT_WAREHOUSE: ['warehouse'],
    OTHER_PARALLEL: [
      ...(!c.flags.hotlineClosed ? ['close'] : []),
      ...(!c.flags.warehouse ? ['warehouse'] : []),
    ],
    REJECTED: ['close'],
    CLOSED: [],
  };
  return map[c.state] || [];
}

export const ACTION_LABELS = {
  accept: 'Potvrdit přijetí a schválit',
  reject: 'Oznámit zamítnutí',
  requestMore: 'Požádat o doplnění podkladů',
  edit: 'Upravit vstupní údaje',
  resume: 'Přijmout doplněné podklady',
  schedule: 'Domluvit svoz televize (4 dny)',
  receive: 'Převzít TV od dopravce',
  match: 'TV odpovídá požadavku',
  fixSerial: 'Upravit překlep v S/N (bez hotline)',
  mismatch: 'Nahlásit větší nesoulad na hotline',
  resolve: 'Vyřešit nesoulad se zákazníkem',
  diagnose: 'Uložit zjištěnou závadu',
  repairChoice: 'Zvolit opravu',
  otherChoice: 'Neopravitelné - jiné řešení',
  repaired: 'Potvrdit provedení opravy',
  pass: 'Kontrola funkčnosti úspěšná',
  fail: 'Kontrola neúspěšná - znovu posoudit',
  agreeSending: 'Domluvit odeslání televize',
  agreeOther: 'Dohodnout jiné řešení se zákazníkem',
  close: 'Vyřídit a uzavřít reklamaci',
  warehouse: 'Předat televizi na sklad',
};

export const ACTION_ROLES = Object.freeze({
  accept: 'hotline',
  reject: 'hotline',
  requestMore: 'hotline',
  edit: 'hotline',
  resume: 'hotline',
  schedule: 'hotline',
  receive: 'opravar',
  match: 'opravar',
  fixSerial: 'opravar',
  mismatch: 'opravar',
  resolve: 'hotline',
  diagnose: 'opravar',
  repairChoice: 'opravar',
  otherChoice: 'opravar',
  repaired: 'opravar',
  pass: 'opravar',
  fail: 'opravar',
  agreeSending: 'hotline',
  agreeOther: 'hotline',
  close: 'hotline',
  warehouse: 'opravar',
});
