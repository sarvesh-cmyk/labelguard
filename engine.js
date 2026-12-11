/* LabelGuard rule engine: pure functions, no DOM, no network.
   Every check reads its thresholds from the reference library passed in,
   so the regulatory team changes behaviour by editing the library, not code. */
(function (root) {
  'use strict';

  var NUTRIENTS = [
    ['energy', 'Energy', 'kcal', ['energy', 'energy value', 'calories', 'calorie', 'energy (kcal)']],
    ['protein', 'Protein', 'g', ['protein', 'proteins']],
    ['carbohydrate', 'Carbohydrate', 'g', ['carbohydrate', 'carbohydrates', 'total carbohydrate', 'total carbohydrates', 'carbs']],
    ['total_sugars', 'Total sugars', 'g', ['total sugars', 'total sugar', 'sugars', 'sugar', 'of which sugars']],
    ['added_sugars', 'Added sugars', 'g', ['added sugars', 'added sugar']],
    ['dietary_fibre', 'Dietary fibre', 'g', ['dietary fibre', 'dietary fiber', 'fibre', 'fiber', 'total dietary fibre']],
    ['total_fat', 'Total fat', 'g', ['total fat', 'fat', 'fats', 'total fats']],
    ['saturated_fat', 'Saturated fat', 'g', ['saturated fat', 'saturated fatty acids', 'saturates', 'sfa']],
    ['trans_fat', 'Trans fat', 'g', ['trans fat', 'trans fatty acids', 'trans fats', 'tfa']],
    ['mufa', 'MUFA', 'g', ['mufa', 'monounsaturated fat', 'monounsaturated fatty acids']],
    ['pufa', 'PUFA', 'g', ['pufa', 'polyunsaturated fat', 'polyunsaturated fatty acids']],
    ['cholesterol', 'Cholesterol', 'mg', ['cholesterol']],
    ['sodium', 'Sodium', 'mg', ['sodium']],
    ['salt', 'Salt', 'g', ['salt', 'salt equivalent']],
    ['calcium', 'Calcium', 'mg', ['calcium']],
    ['iron', 'Iron', 'mg', ['iron']],
    ['zinc', 'Zinc', 'mg', ['zinc']],
    ['magnesium', 'Magnesium', 'mg', ['magnesium']],
    ['iodine', 'Iodine', 'µg', ['iodine']],
    ['vitamin_a', 'Vitamin A', 'µg', ['vitamin a']],
    ['vitamin_c', 'Vitamin C', 'mg', ['vitamin c']],
    ['vitamin_d', 'Vitamin D', 'µg', ['vitamin d', 'vitamin d3', 'vitamin d2']],
    ['vitamin_b12', 'Vitamin B12', 'µg', ['vitamin b12', 'cobalamin']],
    ['folate', 'Folate', 'µg', ['folate', 'folic acid']]
  ];
  var NUT = {};
  NUTRIENTS.forEach(function (n) { NUT[n[0]] = { key: n[0], label: n[1], unit: n[2], syn: n[3] }; });

  var SEV = { critical: 25, major: 8, minor: 3, info: 0 };
  var SEV_ORDER = ['critical', 'major', 'minor', 'info'];

  function norm(s) {
    return String(s == null ? '' : s).toLowerCase()
      .replace(/[‐-―]/g, '-').replace(/\s+/g, ' ').trim();
  }
  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var m = String(v).replace(/,/g, '').match(/-?\d+(\.\d+)?/);
    if (!m) return null;
    var x = parseFloat(m[0]);
    if (/^\s*</.test(String(v))) x = x * 0.999; // "<0.5" reads just under the limit
    return isFinite(x) ? x : null;
  }
  function unitNorm(u) {
    u = norm(u).replace('mcg', 'µg').replace('ug', 'µg').replace('μg', 'µg');
    if (u === 'kj') return 'kJ';
    if (u === 'cal' || u === 'kcal') return 'kcal';
    if (u === 'iu') return 'IU';
    return u || '';
  }
  // convert value in unit `from` to unit `to`; key lets IU convert for vitamin D
  function convert(v, from, to, key) {
    if (v == null) return null;
    from = unitNorm(from); to = unitNorm(to);
    if (!from || from === to) return v;
    if (from === 'kJ' && to === 'kcal') return v / 4.184;
    if (from === 'kcal' && to === 'kJ') return v * 4.184;
    var mass = { g: 1, mg: 1e-3, 'µg': 1e-6 };
    if (from === 'IU' && key === 'vitamin_d') return convert(v / 40, 'µg', to);
    if (mass[from] != null && mass[to] != null) return v * mass[from] / mass[to];
    return null; // unknown pairing: refuse rather than guess
  }
  function nutrientKey(row) {
    if (row.nutrient && NUT[row.nutrient]) return row.nutrient;
    var l = norm(row.label || row.nutrient).replace(/\(.*?\)/g, '').replace(/[:*]/g, '').trim();
    for (var k in NUT) { if (NUT[k].syn.indexOf(l) >= 0) return k; }
    for (var k2 in NUT) {
      if (NUT[k2].syn.some(function (s) { return s.length > 3 && l.indexOf(s) === 0; })) return k2;
    }
    return null;
  }
  function slug(s) { return norm(s).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 60); }

  function rx(pattern) {
    try {
      var p = String(pattern || '').trim();
      if (!p) return null;
      return new RegExp('(^|[^a-z0-9])(' + p + ')(?![a-z0-9])', 'i');
    } catch (e) { return null; }
  }
  function patternsOf(entry) {
    var out = [];
    (entry.patterns || []).forEach(function (p) { if (p) out.push(p); });
    if (!out.length && entry.term) out.push(escapeRx(entry.term));
    return out;
  }
  function escapeRx(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  // remove phrases a rule must ignore (e.g. the mandatory "not intended to treat, cure…" disclaimer)
  function without(text, exc) {
    (exc || []).forEach(function (p) { try { text = text.replace(new RegExp(p, 'gi'), ' '); } catch (e) { } });
    return text;
  }
  function present(v) {
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === 'boolean') return v;
    var n = norm(v); return v != null && n !== '' && n !== 'none' && n !== 'unclear' && n !== 'no' && n !== 'false';
  }
  function findAny(text, patterns, skipNegated) {
    for (var i = 0; i < patterns.length; i++) {
      var r = rx(patterns[i]); if (!r) continue;
      if (!skipNegated) { var m = text.match(r); if (m) return m[2]; continue; }
      // disclaimers ("not intended to treat, cure…") are not claims, even when other text is printed in between
      var g = new RegExp(r.source, 'gi'), mm;
      while ((mm = g.exec(text))) {
        var before = text.slice(Math.max(0, mm.index - 90), mm.index + 1);
        if (!/\b(not|never|no)\s+(intended|meant|designed|to be used)\b|\bnot\s+(to|for)\b|\bdoes\s+not\b|\bwithout\b/.test(before)) return mm[2];
        if (g.lastIndex === mm.index) g.lastIndex++;
      }
    }
    return null;
  }

  /* Build a nutrient table keyed by nutrient, values converted to the catalogue unit. */
  function table(ex) {
    var t = {};
    (ex.nutrition || []).forEach(function (row) {
      var k = nutrientKey(row); if (!k) return;
      var u = row.unit || NUT[k].unit;
      if (k === 'energy' && /kj/i.test(u) && t.energy) return; // keep kcal when both printed
      t[k] = {
        key: k,
        per100: convert(num(row.per100), u, NUT[k].unit, k),
        perServe: convert(num(row.perServe), u, NUT[k].unit, k),
        pctRDA: num(row.pctRDA),
        unsure: !!row.unsure,
        raw: row
      };
    });
    if (!t.sodium && t.salt) {
      t.sodium = { key: 'sodium', derived: true,
        per100: t.salt.per100 == null ? null : t.salt.per100 * 400,
        perServe: t.salt.perServe == null ? null : t.salt.perServe * 400, pctRDA: null };
    }
    return t;
  }

  function evaluate(ex, lib, ctx) {
    ex = ex || {}; lib = lib || {}; ctx = ctx || {};
    var F = [], passes = [];
    function add(id, sev, cat, title, detail, ref, refUrl) {
      var f = { id: id, severity: sev, category: cat, title: title, detail: detail || '', ref: ref || '', refUrl: refUrl || '' };
      F.push(f); return f;
    }
    var liquid = (ex.physicalState || ctx.physicalState) === 'liquid';
    var allText = norm([ex.allText, ex.productName, (ex.claims || []).join(' . '), ex.ingredientsText].join(' . '));
    var ingText = norm(ex.ingredientsText || (ex.ingredients || []).join(', '));
    var ingList = (ex.ingredients && ex.ingredients.length ? ex.ingredients : String(ex.ingredientsText || '').split(/[,;]/))
      .map(function (s) { return String(s).trim(); }).filter(Boolean);
    var T = table(ex);
    var serving = num(ex.servingSize);
    var unreadable = {};
    (ex.unreadable || []).forEach(function (k) { unreadable[k] = true; });
    var rdaMap = {};
    (lib.rda || []).forEach(function (r) { if (r.key && num(r.value) != null) rdaMap[r.key] = r; });

    /* ---------- 1. Library-driven mandatory elements ---------- */
    (lib.mandatory || []).forEach(function (m) {
      if (m.active === false) return;
      if (m.appliesWhen === 'imported' && !ctx.imported) return;
      var v = ex[m.field];
      if (present(v)) { passes.push('Mandatory: ' + (m.title || m.field)); return; }
      if (unreadable[m.field] || norm(v) === 'unclear') add('check:' + m.id, 'minor', 'Needs a human check', 'Could not confirm: ' + (m.title || m.field), 'It looks printed but could not be read clearly. Look at the artwork and, if it is there, fill it in on the Label data tab — this note then clears.', m.ref, m.refUrl);
      else add('mand:' + m.id, m.severity || 'critical', 'Mandatory declaration', (m.title || m.field) + ' not found on artwork', m.note || '', m.ref, m.refUrl);
    });
    (ex.licenceNumbers || []).forEach(function (l, i) {
      var d = String(l).replace(/\D/g, '');
      if (d.length !== 14) add('lic:' + i, 'major', 'Mandatory declaration', 'FSSAI licence/registration number is not 14 digits', 'Read as "' + l + '" (' + d.length + ' digits). Check the number against the licence certificate.', 'FSS (Labelling & Display) Regs 2020 — FSSAI logo and licence number');
    });

    /* ---------- 2. Nutrition table completeness ---------- */
    var hasTable = Object.keys(T).length > 0;
    if (!hasTable && unreadable.nutrition) {
      add('check:nutrition', 'major', 'Needs a human check', 'Nutrition table is printed but could not be read', 'Upload a sharper file, or type the table in on the Label data tab so the RDA and claim checks can run.', 'FSS (Labelling & Display) Regs 2020, Reg 5(3)');
    } else if (!hasTable) {
      add('nut:none', 'critical', 'Nutrition information', 'No nutrition information table could be read', 'Either the table is missing or it was not extracted. Enter it under Label data if it is printed.', 'FSS (Labelling & Display) Regs 2020, Reg 5(3)');
    } else {
      var required = (lib.nutritionRequired && lib.nutritionRequired.length) ? lib.nutritionRequired :
        ['energy', 'protein', 'carbohydrate', 'total_sugars', 'added_sugars', 'total_fat', 'saturated_fat', 'trans_fat', 'sodium'];
      required.forEach(function (k) {
        if (!T[k]) add('nut:missing:' + k, 'critical', 'Nutrition information', (NUT[k] ? NUT[k].label : k) + ' not declared in nutrition table', '', 'FSS (Labelling & Display) Regs 2020, Reg 5(3)');
      });
      var animalFat = /\b(ghee|butter|milk fat|milk solids|cream|egg|lard|tallow|cheese|chicken|mutton|fish oil|animal fat)\b/i.test(ingText);
      if (animalFat && !T.cholesterol) add('nut:missing:cholesterol', 'major', 'Nutrition information', 'Cholesterol not declared although ingredients include fat of animal origin', 'Cholesterol (mg) is required where the product contains fat of animal origin.', 'FSS (Labelling & Display) Regs 2020, Reg 5(3)');
      if (serving == null) add('nut:serving', 'major', 'Nutrition information', 'Serving size not stated or not readable', 'Per-serve values and %RDA cannot be checked without it.', 'FSS (Labelling & Display) Regs 2020, Reg 5(3)');
    }

    /* ---------- 3. Arithmetic: per serve, %RDA, energy, hierarchy ---------- */
    Object.keys(T).forEach(function (k) {
      var r = T[k]; if (r.derived || r.unsure) return;   // unsure = read from a picture, not cross-checked
      var lab = NUT[k].label;
      if (serving != null && r.per100 != null && r.perServe != null) {
        var exp = r.per100 * serving / 100;
        var diff = Math.abs(exp - r.perServe);
        var tol = Math.max(0.05 * Math.max(exp, r.perServe), k === 'energy' ? 1 : (NUT[k].unit === 'g' ? 0.15 : 1.5));
        if (diff > tol) add('math:serve:' + k, 'major', 'Arithmetic', lab + ': per-serve value does not match per-100 value', 'Declared ' + round(r.perServe) + ' ' + NUT[k].unit + ' per serve; ' + round(r.per100) + ' per 100 × ' + serving + ' ' + (ex.servingUnit || '') + ' serving = ' + round(exp) + '.', 'Internal consistency check');
        else passes.push(lab + ': per-serve matches per-100');
      }
      var rda = rdaMap[k];
      if (rda && r.perServe != null) {
        var rv = convert(num(rda.value), rda.unit, NUT[k].unit, k);
        if (rv) {
          var expPct = r.perServe / rv * 100;
          if (r.pctRDA == null) {
            if (rda.mandatoryPct) add('rda:missing:' + k, 'major', 'RDA', lab + ': % contribution to RDA per serve not declared', 'Expected about ' + round(expPct) + '% (RDA ' + rda.value + ' ' + rda.unit + ').', rda.ref, rda.refUrl);
          } else {
            if (r.raw && r.raw.pctRaw) {   // read from a picture without its decimal point: accept the placement that fits
              var pr = r.raw.pctRaw, alt = [0, 1, 2, 3].map(function (d) { return Number(pr) / Math.pow(10, d); }).filter(function (v) { return Math.abs(expPct - v) <= Math.max(1, expPct * 0.05); })[0];
              if (alt != null) r.pctRDA = alt;
            }
            var d2 = Math.abs(expPct - r.pctRDA);
            if (d2 > Math.max(1, expPct * 0.05)) {
              if (rda.mandatoryPct) add('rda:wrong:' + k, 'major', 'RDA', lab + ': %RDA declared as ' + round(r.pctRDA) + '%, calculates to ' + round(expPct) + '%', 'Per serve ' + round(r.perServe) + ' ' + NUT[k].unit + ' ÷ RDA ' + rda.value + ' ' + rda.unit + '.' + (rda.verified ? '' : ' Note: this RDA value is not yet verified in the library.'), rda.ref, rda.refUrl);
              else add('rda:basis:' + k, 'info', 'RDA', lab + ': %RDA ' + round(r.pctRDA) + '% uses a different reference than the library (' + round(expPct) + '% at ' + rda.value + ' ' + rda.unit + ')', 'Fine if the label states its basis (e.g. ICMR RDA for a named group). Confirm the basis printed matches the value used.', rda.ref, rda.refUrl);
            }
            else passes.push(lab + ': %RDA correct');
          }
        }
      }
      if (r.per100 != null && r.per100 < 0) add('math:neg:' + k, 'major', 'Arithmetic', lab + ' has a negative value', '', 'Internal consistency check');
    });
    function v100(k) { return T[k] && T[k].per100 != null && !T[k].unsure ? T[k].per100 : null; }
    var P = v100('protein'), C = v100('carbohydrate'), Fa = v100('total_fat'), E = v100('energy');
    if (P != null && C != null && Fa != null && E != null && E > 0) {
      var calc = 4 * P + 4 * C + 9 * Fa;
      var rel = Math.abs(calc - E) / E;
      if (rel > 0.15 && Math.abs(calc - E) > 8) add('math:energy', 'minor', 'Arithmetic', 'Energy does not agree with protein, carbohydrate and fat', 'Declared ' + round(E) + ' kcal/100; 4×P + 4×C + 9×F = ' + round(calc) + ' kcal. Check fibre, polyols or a typo.', 'Internal consistency check (Atwater factors)');
      else passes.push('Energy agrees with macronutrients');
    }
    if (P != null && C != null && Fa != null && !liquid && P + C + Fa > 100.5)
      add('math:sum100', 'major', 'Arithmetic', 'Protein + carbohydrate + fat exceed 100 g per 100 g', 'Sum is ' + round(P + C + Fa) + ' g.', 'Internal consistency check');
    var S = v100('saturated_fat'), Tr = v100('trans_fat');
    if (Fa != null && (S || 0) + (Tr || 0) > Fa + 0.1) add('math:fat', 'major', 'Arithmetic', 'Saturated + trans fat exceed total fat', round(S || 0) + ' + ' + round(Tr || 0) + ' > ' + round(Fa) + ' g.', 'Internal consistency check');
    var TS = v100('total_sugars'), AS = v100('added_sugars');
    if (TS != null && AS != null && AS > TS + 0.1) add('math:sugar', 'major', 'Arithmetic', 'Added sugars exceed total sugars', round(AS) + ' > ' + round(TS) + ' g.', 'Internal consistency check');
    if (TS != null && C != null && TS > C + 0.1) add('math:carb', 'major', 'Arithmetic', 'Total sugars exceed carbohydrate', round(TS) + ' > ' + round(C) + ' g.', 'Internal consistency check');
    if (T.salt && T.sodium && !T.sodium.derived && T.salt.per100 != null && T.sodium.per100 != null) {
      var expSalt = T.sodium.per100 * 2.5 / 1000;
      if (Math.abs(expSalt - T.salt.per100) > Math.max(0.05, expSalt * 0.1)) add('math:salt', 'minor', 'Arithmetic', 'Salt and sodium do not correspond (salt = sodium × 2.5)', 'Sodium ' + round(T.sodium.per100) + ' mg → salt ' + round(expSalt) + ' g; declared ' + round(T.salt.per100) + ' g.', 'Internal consistency check');
    }

    /* ---------- 4. Claims against library conditions ---------- */
    var matchedClaimText = [];
    (lib.claims || []).forEach(function (c) {
      if (c.active === false) return;
      var hit = findAny(without(allText, c.exceptions), patternsOf(c));
      if (!hit) return;
      matchedClaimText.push(norm(hit));
      var cid = 'claim:' + c.id;
      var label = '"' + hit + '" (' + (c.claim || c.id) + ')';
      if (c.check === 'manual' || !c.nutrient) {
        add(cid, c.severity || 'major', 'Claims', label + ' needs substantiation on file', c.note || 'This claim has conditions that cannot be read from the label alone.', c.ref, c.refUrl);
        return;
      }
      var limit = liquid ? num(c.liquid) : num(c.solid);
      if (limit == null) { add(cid, 'major', 'Claims', label + ' not allowed for ' + (liquid ? 'liquids' : 'solids') + ' in the library', c.note || '', c.ref, c.refUrl); return; }
      var r = T[c.nutrient], val = null, basisTxt = '';
      if (r) {
        if (c.basis === 'pctRDA100') {
          var rd = rdaMap[c.nutrient];
          if (rd && r.per100 != null) { val = r.per100 / convert(num(rd.value), rd.unit, NUT[c.nutrient].unit, c.nutrient) * 100; basisTxt = '% of RDA per 100 ' + (liquid ? 'ml' : 'g'); }
        } else if (r.per100 != null) {
          val = convert(r.per100, NUT[c.nutrient].unit, c.unit || NUT[c.nutrient].unit, c.nutrient); basisTxt = (c.unit || NUT[c.nutrient].unit) + ' per 100 ' + (liquid ? 'ml' : 'g');
        }
      }
      if (val == null && r && r.unsure) { add(cid, 'minor', 'Claims', label + ': confirm the value', (NUT[c.nutrient] ? NUT[c.nutrient].label : c.nutrient) + ' could not be read from the picture. Check it on the artwork.', c.ref, c.refUrl); return; }
      if (val == null) { add(cid, 'major', 'Claims', label + ' cannot be verified', (NUT[c.nutrient] ? NUT[c.nutrient].label : c.nutrient) + ' per 100 is missing from the nutrition table' + (c.basis === 'pctRDA100' ? ' or its RDA is not in the library' : '') + '.', c.ref, c.refUrl); return; }
      var ok = c.op === '>=' ? val >= limit - 1e-9 : (c.op === '<' ? val < limit : val <= limit + 1e-9);
      if (!ok && r && r.unsure) { add(cid, 'minor', 'Claims', label + ': confirm the value', 'Read from the picture as ' + round(val) + ' ' + basisTxt + ' (not cross-checked); the claim needs ' + (c.op || '<=') + ' ' + limit + '. Check the printed value.', c.ref, c.refUrl); return; }
      if (!ok) {
        // what the product does qualify for: claims on the same nutrient and basis whose condition is met
        var alts = (lib.claims || []).filter(function (o) { return o !== c && o.active !== false && o.nutrient === c.nutrient && (o.basis || 'per100') === (c.basis || 'per100') && (o.op || '<=') === (c.op || '<='); })
          .filter(function (o) { var lm = liquid ? num(o.liquid) : num(o.solid); if (lm == null) return false; return o.op === '>=' ? val >= lm - 1e-9 : (o.op === '<' ? val < lm : val <= lm + 1e-9); })
          .map(function (o) { return { text: o.claim, when: 'Product qualifies: ' + round(val) + ' ' + basisTxt + ' meets ' + (o.op || '<=') + ' ' + (liquid ? o.liquid : o.solid) + '.' }; });
        var cf = add(cid, 'critical', 'Claims', label + ' is not supported by the nutrition values', 'Product has ' + round(val) + ' ' + basisTxt + '; the claim needs ' + (c.op || '<=') + ' ' + limit + '.' + (c.verified ? '' : ' (Threshold not yet verified in library.)'), c.ref, c.refUrl);
        cf.suggest = alts.length ? alts : [{ text: 'Remove the claim', when: 'No claim on this nutrient is met at ' + round(val) + ' ' + basisTxt + '.' }, { text: 'Reformulate to reach ' + (c.op || '<=') + ' ' + limit + ' ' + basisTxt.replace(/^.*? per/, 'per'), when: 'Then the claim can stay as written.' }];
      }
      else passes.push('Claim ' + label + ' meets its condition');
    });
    var unknownClaims = [];
    (ex.claims || []).forEach(function (cl) {
      var n = norm(cl); if (!n || n.length < 4) return;
      var known = matchedClaimText.some(function (m) { return n.indexOf(m) >= 0; }) ||
        (lib.terms || []).some(function (t) { return findAny(without(n, t.exceptions), patternsOf(t)); });
      if (!known) unknownClaims.push(cl);
    });
    if (unknownClaims.length) add('claim:unknown', 'minor', 'Claims', unknownClaims.length + ' claim(s) not covered by the library — confirm substantiation is on file', unknownClaims.slice(0, 30).map(function (c) { return '“' + c + '”'; }).join(' · '), 'FSS (Advertising & Claims) Regs 2018; ASCI Code Ch. I');

    /* ---------- 5. Restricted words and phrases ---------- */
    (lib.terms || []).forEach(function (t) {
      if (t.active === false) return;
      var hit = findAny(without(allText, t.exceptions), patternsOf(t), t.severity === 'critical' || t.id === 'disease');
      if (hit) { var tf = add('term:' + t.id, t.severity || 'major', t.body || 'Restricted wording', '"' + hit + '" — ' + (t.title || t.term), t.rule || '', t.ref, t.refUrl); if ((t.suggest || []).length) { tf.suggest = t.suggest; tf.hit = hit; } }
    });

    /* ---------- 6. Ingredients against the register ---------- */
    var reg = (lib.ingredients || []).filter(function (i) { return i.active !== false; });
    var unknown = [], nonVegHits = [];
    ingList.forEach(function (ing) {
      var n = norm(ing);
      var hits = reg.filter(function (e) {
        var names = [e.name].concat(e.synonyms || []).filter(Boolean).map(norm);
        if (e.ins && new RegExp('\\b(ins|e)?\\s?' + escapeRx(String(e.ins).toLowerCase()) + '\\b').test(n)) return true;
        return names.some(function (nm) { return nm && (n === nm || (nm.length > 3 && new RegExp('(^|[^a-z])' + escapeRx(nm) + '([^a-z]|$)').test(n))); });
      });
      if (!hits.length) { unknown.push(ing); return; }
      var label = ing.length > 60 ? null : ing;
      hits.forEach(function (e) {
        var id = 'ing:' + e.id;
        var ingName = label || e.name;
        if (e.nonVeg) nonVegHits.push(ingName);
        if (e.status === 'not_permitted') add(id, 'critical', 'Ingredients', ingName + ' is not permitted', e.note || '', e.ref, e.refUrl);
        else if (e.status === 'under_review') add(id, 'major', 'Ingredients', ingName + ' is under regulatory review / watch', e.note || '', e.ref, e.refUrl);
        else if (e.status === 'approval_needed') add(id, 'major', 'Ingredients', ingName + ' needs prior approval (novel / non-specified)', e.note || 'Attach the FSSAI approval reference before release.', e.ref, e.refUrl);
        else if (e.status === 'restricted') add(id, 'minor', 'Ingredients', ingName + ' is permitted with restrictions', (e.limit ? 'Limit: ' + e.limit + '. ' : '') + (e.note || 'Confirm category and dosage against the formulation.'), e.ref, e.refUrl);
        if (e.labelStatement) {
          var words = norm(e.labelStatement).split(/[^a-z0-9]+/).filter(function (w) { return w.length > 4; });
          var have = words.filter(function (w) { return allText.indexOf(w) >= 0; }).length;
          if (words.length && have / words.length < 0.6) add(id + ':stmt', 'major', 'Ingredients', 'Required statement for ' + e.name + ' not found', 'Expected wording: "' + e.labelStatement + '"', e.ref, e.refUrl);
        }
      });
    });
    if (unknown.length) add('ing:unknown', 'info', 'Ingredients', unknown.length + ' ingredient(s) not in the register', unknown.slice(0, 25).join(' · ') + (unknown.length > 25 ? ' …' : '') + '. Regulatory can add them to the register so future scans check them.', 'LabelGuard ingredient register');

    /* ---------- 7. Veg / non-veg logo consistency ---------- */
    var vm = norm(ex.vegMark);
    if (nonVegHits.length && vm === 'veg') add('veg:conflict', 'critical', 'Veg / non-veg', 'Green (veg) mark used but ingredients are of animal origin', nonVegHits.join(', '), 'FSS (Labelling & Display) Regs 2020, Reg 5(4)');
    if (!nonVegHits.length && vm === 'nonveg') add('veg:conflict2', 'major', 'Veg / non-veg', 'Brown (non-veg) mark used but no non-veg ingredient was matched', 'Confirm the formulation; the register may be missing an entry.', 'FSS (Labelling & Display) Regs 2020, Reg 5(4)');

    /* ---------- 8. Allergens ---------- */
    var stmt = norm(ex.allergenStatement);
    (lib.allergens || []).forEach(function (a) {
      if (a.active === false) return;
      var kw = (a.keywords || []).filter(Boolean);
      var hit = findAny(without(ingText, a.exceptions), kw.map(escapeRx));
      if (!hit) return;
      var declared = stmt && (findAny(stmt, kw.map(escapeRx).concat([escapeRx(a.name)])) || stmt.indexOf(norm(a.name)) >= 0);
      if (!declared && !stmt && unreadable.allergenStatement) add('check:allergen:' + a.id, 'minor', 'Needs a human check', a.name + ' in ingredients — allergen line could not be read', 'Check the artwork declares it.', a.ref, a.refUrl);
      else if (!declared) add('allergen:' + a.id, 'critical', 'Allergens', a.name + ' present ("' + hit + '") but not in the allergen declaration', a.note || '', a.ref, a.refUrl);
      else passes.push('Allergen declared: ' + a.name);
    });

    /* ---------- 9. Company internal rules ---------- */
    (lib.internal || []).forEach(function (r) {
      if (r.active === false) return;
      var id = 'int:' + r.id, sev = r.severity || 'major';
      if (r.type === 'forbidden_term') {
        var h = findAny(without(allText, r.exceptions), patternsOf(r)); if (h) add(id, sev, 'Company rule', (r.title || 'Forbidden wording') + ': "' + h + '"', r.note || '', r.ref || 'Internal guideline', r.refUrl);
      } else if (r.type === 'required_text') {
        if (!findAny(allText, patternsOf(r))) add(id, sev, 'Company rule', (r.title || 'Required text') + ' missing', r.note || '', r.ref || 'Internal guideline', r.refUrl);
      } else if (r.type === 'nutrient_max' || r.type === 'nutrient_min') {
        var vv = v100(r.nutrient), lim = num(liquid && r.liquid != null ? r.liquid : r.solid);
        if (vv != null && lim != null && (r.type === 'nutrient_max' ? vv > lim : vv < lim)) add(id, sev, 'Company rule', (r.title || r.nutrient) + ': ' + round(vv) + ' per 100 ' + (r.type === 'nutrient_max' ? 'above' : 'below') + ' internal limit ' + lim, r.note || '', r.ref || 'Internal guideline', r.refUrl);
      }
    });

    /* ---------- 10. Extraction uncertainty ---------- */
    (ex.labelIssues || []).forEach(function (t, i) { add('label:' + i, 'major', 'Nutrition information', t, 'Seen on the artwork text. Correct it before print.', 'FSS (Labelling & Display) Regs 2020, Reg 5(3)'); });
    if ((ex.uncertain || []).length) add('ocr', 'info', 'Legibility', (ex.uncertain.length) + ' item(s) could not be read with confidence', ex.uncertain.slice(0, 20).join(' · ') + '. If small print is hard to read for the scanner it may be for consumers too — check print size and contrast.', 'FSS (Labelling & Display) Regs 2020 — legibility');

    // de-duplicate ids (same rule hit twice)
    var seen = {}; F = F.filter(function (f) { if (seen[f.id]) return false; seen[f.id] = 1; return true; });
    return { findings: F, passes: passes, table: T };
  }

  function score(findings, waived) {
    waived = waived || {};
    var open = findings.filter(function (f) { return !waived[f.id]; });
    var counts = { critical: 0, major: 0, minor: 0, info: 0 };
    var pen = 0;
    open.forEach(function (f) { counts[f.severity] = (counts[f.severity] || 0) + 1; pen += SEV[f.severity] || 0; });
    var s = Math.max(0, 100 - pen);
    if (counts.critical > 0) s = Math.min(s, 49);
    return { score: Math.round(s), counts: counts, open: open.length };
  }

  /* Workflow status from verified acts. acts: [{uid, type, dept, decision, v, dataHash, at}] */
  function status(o) {
    var cfg = o.config || {}, roles = o.roles || {}, ver = o.version || {};
    var depts = cfg.requiredDepts || ['npd', 'artwork', 'qc', 'regulatory', 'packaging'];
    var minScore = num(cfg.minScore) || 90;
    var byVotes = cfg.approvalRule === 'votes', minVotes = Math.max(1, num(cfg.minVotes) || 4);
    var res = { byDept: {}, valid: [], invalid: [], code: 'review', label: 'In review', rule: byVotes ? 'votes' : 'departments', minVotes: minVotes };
    depts.forEach(function (d) { res.byDept[d] = { approve: [], changes: [], reject: [] }; });
    (o.acts || []).forEach(function (a) {
      if (a.type !== 'vote') return;
      var why = null, role = roles[a.uid];
      if (a.v !== ver.v) why = 'older version';
      else if (!role || role.dept !== a.dept) why = 'voter not in ' + a.dept;
      else if (a.dataHash !== o.dataHash) why = 'label data changed after vote';
      else if (cfg.creatorCanApprove === false && a.uid === ver.createdBy && a.dept !== 'artwork') why = 'uploader cannot approve for ' + a.dept;
      if (why) { res.invalid.push({ act: a, why: why }); return; }
      res.valid.push(a);
      if (!res.byDept[a.dept] && byVotes) res.byDept[a.dept] = { approve: [], changes: [], reject: [] };
      if (res.byDept[a.dept]) res.byDept[a.dept][a.decision] && res.byDept[a.dept][a.decision].push(a);
    });
    var anyReject = res.valid.some(function (a) { return a.decision === 'reject'; });
    var anyChanges = res.valid.some(function (a) { return a.decision === 'changes'; });
    var approvers = {}; res.valid.forEach(function (a) { if (a.decision === 'approve') approvers[a.uid] = 1; });
    res.approvals = Object.keys(approvers).length;
    var allApproved = byVotes ? res.approvals >= minVotes : depts.every(function (d) { return res.byDept[d].approve.length > 0; });
    var sc = o.score || { score: 0, counts: { critical: 1 } };
    res.missing = byVotes ? [] : depts.filter(function (d) { return !res.byDept[d].approve.length; });
    res.votesNeeded = byVotes ? Math.max(0, minVotes - res.approvals) : 0;
    if (byVotes && allApproved) { anyReject = false; anyChanges = false; }   // enough approvals: a minority vote is recorded but does not block
    if (o.released) { res.code = 'released'; res.label = 'Released for print'; }
    else if (!ver.extracted) { res.code = 'draft'; res.label = 'Draft — awaiting scan'; }
    else if (anyReject) { res.code = 'rejected'; res.label = 'Rejected'; }
    else if (anyChanges) { res.code = 'changes'; res.label = 'Changes requested'; }
    else if (allApproved && sc.counts.critical === 0 && sc.score >= minScore) { res.code = 'ready'; res.label = 'Ready for release'; }
    else if (allApproved) { res.code = 'blocked'; res.label = 'Approved, but score below gate'; }
    return res;
  }


  /* ---------- built-in label reader (no AI): turns label text into label data ---------- */
  function parseLabelText(text, hint) {
    hint = hint || {};
    var raw = String(text || '').replace(/\r/g, '').replace(/[ \t\u00a0]+/g, ' ');
    if (hint.ocr) {   // common text-recognition slips on labels
      raw = raw.replace(/[{]/g, '(').replace(/[}]/g, ')').replace(/\bfssa[l1|!]\b/gi, 'FSSAI').replace(/\b[ul]c\.?\s*no\b/gi, 'Lic. No').replace(/\(\s*[f{]?g\s*\)|\bfg\)/g, '(g)').replace(/\b([Ff])[eo]t\b/g, '$1at')
        .replace(/\b(Sug)ers\b/gi, '$1ars').replace(/\btre[ea]t\b/gi, 'treat').replace(/\bMi[lI1]?k\b/g, 'Milk').replace(/\b[kKlI1|]solate\b/g, 'Isolate').replace(/\bBi[lI1]ion\b/g, 'Billion').replace(/\bGlu[lt]en\b/g, 'Gluten').replace(/\bFi[bt][ret]{1,3}\b/g, 'Fibre').replace(/\bSodium\s*mg\)/gi, 'Sodium (mg)').replace(/([a-z]{3,})[.:;]\s+(?=[a-z])/g, '$1, ')
        .replace(/(\d)\s*[¢©]\s*g\b/g, '$1 g').replace(/(\d)[¢©]/g, '$1').replace(/\bO\s?g\b/g, '0 g')
        .replace(/^[^A-Za-z0-9\n]{0,3}(?:[A-Za-z]{1}\s+)?(?=[A-Z])/gm, '');
    }
    var flat = raw.replace(/\s+/g, ' ');
    function grab(re, group) { var m = flat.match(re); return m ? (m[group || 0] || '').trim() : null; }
    var x = { productName: hint.name || null, physicalState: hint.physicalState || null, nutrition: [], claims: [], logos: [], warnings: [], uncertain: [], unreadable: [], source: 'built-in reader' };

    // ingredients: from "Ingredients:" up to the next known heading
    var stop = '(?=\\b(?:excipients?\\s*:|per\\s*serv\\w*|nutritional\\s*(?:information|composition|facts)|allergen\\w*|contains\\s*:?\\s*(?:wheat|milk|soy|gluten|nuts?|peanut|egg|fish|sulph|sulf)|nutrition\\w*|storage|store\\s|net\\s*(?:wt|weight|quantity|qty)|mfg|manufactured|marketed|packed|best\\s*before|use\\s*by|batch|how\\s*to\\s*use|directions|serving\\s*size|mrp\\b)|$)';
    var ing = flat.match(new RegExp('\\b(?:key\\s+)?ingredients?\\s*[:\\-]\\s*([\\s\\S]{5,2500}?)' + stop, 'i'));
    if (ing) {
      x.ingredientsText = ing[1].replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim();
      var exc = raw.match(/\bexcipients?\s*[:\-]\s*([^\n]{3,400}?)(?=\s*(?:per\s*serv|nutrition|\n|$))/i);
      if (exc && x.ingredientsText.indexOf(exc[1].trim()) < 0) x.ingredientsText += ', ' + exc[1].trim();
      // split on commas that are not inside brackets
      var parts = [], depth = 0, cur = '';
      for (var i = 0; i < x.ingredientsText.length; i++) {
        var ch = x.ingredientsText[i];
        if ('([{'.indexOf(ch) >= 0) depth++; else if (')]}'.indexOf(ch) >= 0) depth = Math.max(0, depth - 1);
        if ((ch === ',' || ch === ';') && depth === 0) { if (cur.trim()) parts.push(cur.trim()); cur = ''; } else cur += ch;
      }
      if (cur.trim()) parts.push(cur.trim());
      x.ingredients = parts.slice(0, 200);
      // sub-ingredients inside brackets also count for allergen and register checks
      parts.forEach(function (p) { var b = p.match(/[\(\[]([^\)\]]+)[\)\]]/g); if (b) b.forEach(function (s) { s.slice(1, -1).split(/[,;&]| and /).forEach(function (q) { q = q.trim(); if (q.length > 2 && !/^\d/.test(q)) x.ingredients.push(q); }); }); });
    } else { x.ingredients = []; }

    var alLine = hint.ocr && raw.match(/\ballergen[^:\n]{0,40}:[^\n]{3,200}/i);
    x.allergenStatement = alLine ? alLine[0].trim() : grab(/\b(?:allergen[^:.]{0,40}:\s*[^.]{3,200}\.?|contains\s*:?\s*(?:wheat|milk|soy|soya|gluten|tree nuts?|nuts?|peanuts?|eggs?|fish|crustacean|sulph\w*|sulf\w*)[^.]{0,160}\.?|may contain[^.]{3,160}\.?)/i);
    var ss = flat.match(/serving\s*size\s*[:\-]?\s*(\d+(?:\.\d+)?)\s*(g|gm|grams?|ml)\b/i) || flat.match(/per\s*serv(?:ing|e)\s*\(?\s*(\d+(?:\.\d+)?)\s*(g|gm|grams?|ml)\b/i) || flat.match(/\bper\s*(\d+(?:\.\d+)?)\s*(g|gm|ml)\b(?!\s*of)/i);
    if (ss && Number(ss[1]) !== 100) { x.servingSize = Number(ss[1]); x.servingUnit = /ml/i.test(ss[2]) ? 'ml' : 'g'; }
    if (!x.physicalState && x.servingUnit) x.physicalState = x.servingUnit === 'ml' ? 'liquid' : 'solid';

    // nutrition rows
    var NUTS = []; Object.keys(NUT).forEach(function (k) { NUT[k].syn.forEach(function (s) { NUTS.push([s, k]); }); });
    NUTS.sort(function (a, b) { return b[0].length - a[0].length; });
    var hasPer100 = /per\s*100\s*(g|gm|ml)/i.test(flat);
    var startIdx = flat.search(/nutrition(al)?\s*(information|facts|composition|value|panel)/i);
    var zone = startIdx >= 0 ? raw.slice(Math.max(0, raw.toLowerCase().indexOf(flat.slice(startIdx, startIdx + 20).toLowerCase()))) : raw;
    if (hint.ocr) zone = raw;   // headings are often misread in pictures: look for nutrient rows everywhere
    var segs = zone.split(/\n|,(?=\s*[A-Za-z])|;/);
    var seen = {};
    segs.slice(0, hint.ocr ? 800 : 160).forEach(function (seg) {
      var s0 = norm(seg).replace(/^[^a-z]+/, '');
      var dash = s0.search(/\s[\u2013\u2014\-:]\s*[a-z]/);
      if (dash > 0 && !NUTS.some(function (n) { return s0.indexOf(n[0]) === 0; })) s0 = s0.slice(dash + 1).replace(/^[^a-z]+/, '');
      for (var j = 0; j < NUTS.length; j++) {
        var nm = NUTS[j][0], key = NUTS[j][1];
        if (s0.indexOf(nm) !== 0) continue;
        if (seen[key] && !hint.ocr) continue;
        if (/[a-z]/.test(s0.charAt(nm.length)) ) continue; // "proteins" vs "protein blend" style guard below
        var rest = s0.slice(nm.length);
        if (/^\s*(blend|isolate|powder|concentrate|source|delivery|quality)/.test(rest)) continue;
        var unitM = rest.match(/\(\s*(kcal|kj|g|gm|mg|mcg|µg|ug|iu)\s*\)/) || rest.match(/\d\s*(kcal|kj|g|gm|mg|mcg|µg|ug|iu)\b/);
        var pct = null, nums = [];
        var re = /(-?\d+(?:\.\d+)?)\s*(%)?/g, m;
        if (hint.ocr) rest = rest.replace(/^\s*\(\s*[g9q0]\s*[)|]?/, ' (g) ').replace(/(^|[\s|])[oO](?=[\s|%]|$)/g, '$10');   // "(9)" / "(0" = "(g)"; a lone "o" in a number column = 0
        var body = rest.replace(/\(\s*(kcal|kj|g|gm|mg|mcg|µg|ug|iu)\s*\)/g, ' ')
          .replace(/(^|[^a-z])(nil|nd|n\.d\.?|not detected|bdl|below detection limit|traces?|absent)(?![a-z])/g, '$1 0 ');   // printed words that mean zero
        if (hint.ocr) { var fn = body.search(/\d/); if (fn >= 0) { var tail = body.slice(fn).search(/[a-z]{3,}/); if (tail > 0) body = body.slice(0, fn + tail); } }
        var strs = [];
        while ((m = re.exec(body))) { if (m[2]) pct = Number(m[1]); else { nums.push(Number(m[1])); strs.push(m[1]); } if (nums.length >= 3) break; }
        if (!nums.length && pct == null) {
          if (hint.ocr && !seen[key]) { x.nutrition.push({ nutrient: key, label: seg.trim().slice(0, 60), unit: NUT[key].unit, per100: null, perServe: null, pctRDA: null, unsure: true, _n: 0 }); seen[key] = 1; }
          if (hint.ocr) break; continue;
        }
        if (seen[key]) {   // the same row read twice (two reading passes): keep the reading with more numbers
          var prevI = -1; x.nutrition.forEach(function (r, ix) { if (r.nutrient === key) prevI = ix; });
          if (prevI < 0 || (x.nutrition[prevI]._n || 0) >= nums.length + (pct != null ? 1 : 0)) break;
          x.nutrition.splice(prevI, 1);
        }
        var gAfter = key === 'energy' && /\d\s*(g|gm|mg)\b/.test(rest.replace(/\(\s*(kcal|kj)\s*\)/g, ''));
        if (gAfter && unitM && /^(kcal|kj)$/.test(unitM[1])) { x.labelIssues = x.labelIssues || []; if (x.labelIssues.indexOf('Energy value is printed with "g" — energy must be in kcal') < 0) x.labelIssues.push('Energy value is printed with "g" — energy must be in kcal'); }
        if (key === 'energy' && unitM && !/^(kcal|kj)$/.test(unitM[1]) && /\bkcal\b|\bkj\b/.test(nm + seg.toLowerCase())) {
          x.labelIssues = x.labelIssues || []; if (!x.labelIssues.length || x.labelIssues.indexOf('Energy is printed with unit "' + unitM[1] + '" — energy must be in kcal') < 0) x.labelIssues.push('Energy is printed with unit "' + unitM[1] + '" — energy must be in kcal');
          unitM = /kj/i.test(seg) && !/kcal/i.test(seg) ? [0, 'kj'] : [0, 'kcal'];
        }
        var row = { nutrient: key, label: seg.trim().slice(0, 60), unit: unitM ? unitM[1].replace('gm', 'g').replace('ug', 'µg').replace('mcg', 'µg') : NUT[key].unit, per100: null, perServe: null, pctRDA: null };
        if (hasPer100 && nums.length >= 2) { row.per100 = nums[0]; row.perServe = nums[1]; row.pctRDA = pct != null ? pct : (nums.length >= 3 ? nums[2] : null); }
        else if (hasPer100 && nums.length === 1 && pct == null) { row.per100 = nums[0]; }
        else { row.perServe = nums[0]; row.pctRDA = pct != null ? pct : (nums.length >= 2 ? nums[1] : null); }
        if (hint.ocr) { row._s = strs.slice(); row._n = nums.length + (pct != null ? 1 : 0); }
        x.nutrition.push(row); seen[key] = 1; break;
      }
    });

    if (hint.ocr && x.nutrition.length && !hasPer100 && x.servingSize) {
      // per-serve-only table: a value can't weigh more than the serving itself, so put back the lost decimal point
      var restored = [];
      x.nutrition.forEach(function (r) {
        var t = (r._s || [])[0]; if (t == null || t.indexOf('.') >= 0 || r.perServe == null) return;
        var cap = r.unit === 'g' ? x.servingSize : r.unit === 'kcal' ? 9 * x.servingSize : r.unit === 'kj' ? 38 * x.servingSize : null; if (!cap) return;
        var d = /^0\d/.test(t) ? t.length - 1 : 0, v = Number(t) / Math.pow(10, d);
        while (v > cap && d < 3) { d++; v = Number(t) / Math.pow(10, d); }
        if (d) { r.perServe = v; restored.push(r); }
        var p = (r._s || [])[1]; if (p != null && p.indexOf('.') < 0 && r.pctRDA != null) { if (/^0\d/.test(p)) r.pctRDA = Number(p) / Math.pow(10, p.length - 1); else if (p.length > 1) r.pctRaw = p; }
      });
      var gv = function (k) { var r = x.nutrition.filter(function (q) { return q.nutrient === k; })[0]; return r ? r.perServe : null; };
      var En = gv('energy'), Pp = gv('protein') || 0, Cc = gv('carbohydrate'), Ff = gv('total_fat') || 0;
      var energyOk = En != null && Cc != null && Math.abs(4 * Pp + 4 * Cc + 9 * Ff - En) <= Math.max(2, En * 0.12);
      if (restored.length) {
        if (!energyOk) restored.forEach(function (r) { r.unsure = true; });
        x.uncertain.push('Decimal points restored in the nutrition table (picture text)' + (energyOk ? ' — energy agrees with protein, carbohydrate and fat' : '') + ' — confirm the values on the Label data tab');
      }
      x.nutrition.forEach(function (r) { delete r._s; delete r._n; });
    }
    x.nutrition.forEach(function (r) { delete r._n; if (!hasPer100) delete r._s; });
    if (hint.ocr && hasPer100 && x.nutrition.length) {
      // Text recognised from a picture often drops decimal points ("68.68" -> "6868").
      // Restore them: per-100 x serving / 100 must equal per-serve, and the table uses one number of decimals.
      var P10 = function (d) { return Math.pow(10, d); };
      var minD = function (t) { return /^0\d/.test(t) ? t.length - 1 : 0; };          // "045" can only be 0.45
      var places = function (t) { var i = t.indexOf('.'); return i < 0 ? null : t.length - i - 1; };
      var limOf = function (r) { return r.unit === 'kcal' ? 900 : r.unit === 'kj' ? 3800 : r.unit === 'g' ? 100 : r.unit === 'mg' ? 50000 : 1e9; };
      var vals = function (r) { var s = r._s || [], hp = hasPer100 && s.length >= 2; return { a: hp ? s[0] : (hasPer100 && s.length === 1 ? s[0] : null), b: hp ? s[1] : (!hasPer100 ? s[0] : null), c: hp ? s[2] : (!hasPer100 ? s[1] : null) }; };
      var seenD = [];
      x.nutrition.forEach(function (r) {
        var v = vals(r); r._v = v;
        if (!v.a || !v.b || !x.servingSize) return;
        var A = Number(v.a), B = Number(v.b), lim = limOf(r), best = null; r._all = [];
        var r1 = places(v.a) != null ? [0, 0] : [minD(v.a), 3], r2 = places(v.b) != null ? [0, 0] : [minD(v.b), 3];
        for (var d1 = r1[0]; d1 <= r1[1]; d1++) for (var d2 = r2[0]; d2 <= r2[1]; d2++) {
          var a = A / P10(d1), b = B / P10(d2); if (a > lim) continue;
          if (Math.abs(a * x.servingSize / 100 - b) <= Math.max(0.06 * b, 0.02)) { r._all.push([d1, d2]); if (!best || d1 + d2 < best[0] + best[1]) best = [d1, d2]; }
        }
        if (best) { r._ok = best; var pa = places(v.a); seenD.push(pa != null ? pa : best[0]); }
      });
      var dom = 0;
      if (seenD.length >= 2) { var cnt = {}; seenD.forEach(function (d) { cnt[d] = (cnt[d] || 0) + 1; }); dom = +Object.keys(cnt).sort(function (a, b) { return cnt[b] - cnt[a] || b - a; })[0]; }
      var fixedAny = false, bad = [], check = [];
      var withDom = function (t) { if (t == null) return null; if (places(t) != null) return Number(t); var d = Math.max(minD(t), t.length > dom ? dom : 0); if (d) fixedAny = true; return Number(t) / P10(d); };
      x.nutrition.forEach(function (r) {
        var v = r._v, ok = r._ok, lab = NUT[r.nutrient].label;
        if (ok && dom && places(v.a) == null && ok[0] !== dom) { var alt = (r._all || []).filter(function (c) { return c[0] === dom; }).sort(function (p, q) { return p[1] - q[1]; })[0]; if (alt) ok = alt; else if (v.a.length > dom) ok = null; }   // prefer the table's decimals
        if (ok) {
          if (ok[0] || ok[1]) fixedAny = true;
          r.per100 = Number(v.a) / P10(ok[0]); r.perServe = Number(v.b) / P10(ok[1]);
          if (v.c != null && places(v.c) == null) r.pctRaw = v.c;
          if (v.c != null) r.pctRDA = places(v.c) != null ? Number(v.c) : Number(v.c) / P10(Math.max(ok[1], minD(v.c)));
        } else {
          r.per100 = withDom(v.a); r.perServe = withDom(v.b); r.pctRDA = withDom(v.c);
          if (r.per100 != null && r.per100 > limOf(r)) r.per100 = null;
          if (r.per100 != null && r.perServe != null && x.servingSize && Math.abs(r.per100 * x.servingSize / 100 - r.perServe) > Math.max(0.1 * r.perServe, 0.2)) { r.per100 = r.perServe = r.pctRDA = null; }
          if (r.per100 == null && r.perServe == null) { r.unsure = true; bad.push(lab); } else check.push(lab);
        }
        if (!ok && r.per100 != null) r.unsure = true;
        delete r._s; delete r._v; delete r._ok; delete r._all;
      });
      if (bad.length && x.unreadable.indexOf('nutrition') < 0) x.unreadable.push('nutrition');
      if (bad.length) x.uncertain.push('Nutrition rows that could not be read from the picture: ' + bad.join(', ') + ' — check them on the artwork');
      if (check.length) x.uncertain.push('Nutrition rows read from the picture but not cross-checked: ' + check.join(', ') + ' — confirm on the Label data tab');
      if (fixedAny) x.uncertain.push('Decimal points in the nutrition table were restored automatically (picture text) — confirm the values on the Label data tab');
    }
    var lic = []; var lre = /(?:lic(?:en[cs]e)?\.?\s*no\.?|fssai(?:\s*lic\w*)?(?:\s*no\.?)?|reg(?:istration)?\.?\s*no\.?)\s*[:\-]?\s*(\d[\d\s]{12,18}\d)/gi, lm;
    var licPartial = [];
    while ((lm = lre.exec(flat))) {
      var d = lm[1].replace(/\s/g, '');
      if (hint.ocr && d.length !== 14) { licPartial.push(d); continue; }   // a picture misread: don't guess digits
      if (d.length >= 14 && lic.indexOf(d.slice(0, 14)) < 0) lic.push(d.slice(0, 14));
    }
    if (licPartial.length) x.uncertain.push('Licence number(s) only partly read (' + licPartial.join(', ') + ') — check them on the artwork');
    x.licenceNumbers = lic;
    if (hint.ocr && !lic.length) { var pl = flat.match(/(?:lic(?:en[cs]e)?\.?\s*no\.?|fssai)\s*[:\-]?\s*(\d[\d\s]{9,13}\d)/i); if (pl) x.uncertain.push('Licence number only partly read (' + pl[1].replace(/\s/g, '') + ') — check it on the artwork'); }
    x.netQuantity = grab(/\bnet\.?\s*(?:wt\.?|weight|quantity|qty|content)\.?\s*[:\-]?\s*(\d+(?:\.\d+)?\s*(?:kg|g|gm|grams?|mg|ml|l|ltr|litres?|capsules?|tablets?|sachets?|n))\b/i, 1);
    x.mrp = /\b(m\.?r\.?p|u\.?s\.?p|retail\s*sale\s*price)\b/i.test(flat) ? (grab(/\b(?:m\.?r\.?p|u\.?s\.?p|retail\s*sale\s*price)[^\n]{0,40}/i) || 'MRP (printed)') : null;
    x.consumerCare = grab(/\b(?:customer|consumer)\s*care[^.]{0,160}/i) || grab(/[\w.+-]+@[\w-]+\.[\w.]+/) || null;
    x.manufacturerAddress = grab(/\b(?:(?:manufactured|marketed|packed|owned|distributed|imported)(?:\s*(?:&|and)\s*\w+)*\s*by|mfd\.?\s*by|mkt\.?\s*by)\s*:?\s*[^]{10,300}?(?:\d{6}\b|$)/i)
      || grab(/\b(?:(?:manufactured|marketed|packed|owned|distributed|imported)(?:\s*(?:&|and)\s*\w+)*\s*by|mfd\.?\s*by|mkt\.?\s*by)\s*:?\s*[^]{10,330}?(?=\s*(?:fssai|lic\.|for any|call us|e-?mail|$))/i)
      || (hint.ocr ? grab(/\b(?:(?:manufactured|marketed|packed|owned|distributed|imported)(?:\s*(?:&|and)\s*\w+)*\s*by|mfd\.?\s*by|mkt\.?\s*by)\s*:?\s*[^]{10,180}/i) : null);
    x.mfgDate = grab(/\b(?:mfg|mfd|manufactur\w*|pkd|packed|packing)\.?\s*(?:date|on|dt)\b[^A-Za-z]{0,20}[^\n]{0,20}/i);
    x.bestBefore = grab(/\b(?:best\s*before|use\s*by|expiry|exp\.?\s*(?:date|dt))\b[^\n.]{0,40}/i);
    x.batch = grab(/\b(?:batch|lot)\s*(?:no|number|code)?\.?\b[^\n]{0,20}/i);
    x.storage = grab(/\b(?:store[sd]?|storage)\b[^.]{3,160}/i);
    x.countryOfOrigin = grab(/\bcountry\s*of\s*origin\s*[:\-]?\s*([A-Za-z ]{3,30})/i, 1);
    x.instructions = grab(/\b(?:how\s*to\s*use|directions?\s*(?:for|of)\s*use|usage)\b[^.]{0,200}/i);
    x.fssaiLogo = 'unclear'; x.vegMark = 'unclear';
    x.unreadable = ['fssaiLogo', 'vegMark'];
    if (hint.ocr) {   // from a picture, "not found" may just mean "not read": ask a person instead of failing it
      [['ingredientsText', x.ingredientsText], ['licenceNumbers', lic.length], ['manufacturerAddress', x.manufacturerAddress], ['netQuantity', x.netQuantity], ['mrp', x.mrp], ['consumerCare', x.consumerCare], ['allergenStatement', x.allergenStatement], ['bestBefore', x.bestBefore], ['batch', x.batch], ['mfgDate', x.mfgDate], ['nutrition', x.nutrition.length]]
        .forEach(function (f) { if (!f[1]) x.unreadable.push(f[0]); });
    }
    if (!x.ingredientsText) x.uncertain.push('No ingredient statement found in the text');
    if (!x.nutrition.length) x.uncertain.push('No nutrition table found in the text');
    x.uncertain.push('Logos and the veg / non-veg mark cannot be seen by the built-in reader — check them on the artwork');
    var ean = function (g) { var t = 0; for (var i = 0; i < 12; i++) t += (+g[i]) * (i % 2 ? 3 : 1); return (10 - t % 10) % 10 === +g[12]; };
    var gs = []; (flat.replace(/(\d)\s(?=\d)/g, '$1').match(/\b89\d{11}\b/g) || []).forEach(function (g) { if (ean(g) && gs.indexOf(g) < 0) gs.push(g); });
    if (gs.length) x.gtin = gs[0];
    if (gs.length > 1) x.uncertain.push('More than one barcode found (' + gs.join(', ') + ') — one artwork should hold one SKU; check you uploaded the right files');
    x.allText = raw.slice(0, 30000);
    return x;
  }

  /* Check one line of copy (a claim, tagline or headline) against the library and suggest wording that can work. */
  function checkLine(line, lib, ex) {
    ex = ex || {};
    var probe = Object.assign({}, ex, { allText: line, claims: [line], productName: ex.productName || 'x', ingredientsText: '', ingredients: [], unreadable: [], uncertain: [] });
    if (!ex.nutrition) probe.nutrition = [];
    var ev = evaluate(probe, lib, {});
    var out = ev.findings.filter(function (f) { return /^(term:|claim:|label:)/.test(f.id) || f.category === 'Claims'; });
    var liq = (ex.physicalState || '') === 'liquid';
    out.forEach(function (f) {
      var cm = /^claim:(.+)$/.exec(f.id), c = cm && (lib.claims || []).filter(function (q) { return q.id === cm[1]; })[0];
      if (c && !f.suggest && /cannot be verified/.test(f.title)) {
        var lim = liq ? c.liquid : c.solid, u = (c.unit || (NUT[c.nutrient] || {}).unit || '') + ' per 100 ' + (liq ? 'ml' : 'g');
        f.suggest = [{ text: 'Allowed if ' + ((NUT[c.nutrient] || {}).label || c.nutrient) + ' is ' + (c.op || '<=') + ' ' + lim + ' ' + (c.basis === 'pctRDA100' ? '% of RDA per 100 ' + (liq ? 'ml' : 'g') : u), when: 'Pick the artwork above to check its numbers automatically.' }]
          .concat((lib.claims || []).filter(function (o) { return o !== c && o.nutrient === c.nutrient && (o.op || '<=') === (c.op || '<=') && o.active !== false; }).map(function (o) { return { text: o.claim, when: 'Needs ' + (o.op || '<=') + ' ' + (liq ? o.liquid : o.solid) + ' ' + (o.basis === 'pctRDA100' ? '% of RDA per 100 ' + (liq ? 'ml' : 'g') : u) + '.' }; }));
      }
      if (f.hit && f.suggest) f.rewrites = f.suggest.filter(function (s) { return s.replace != null; }).map(function (s) {
        if (s.whole) return { text: String(s.text).replace(/^["“]|["”]$/g, ''), when: s.when || '' };
        var re = new RegExp(escapeRx(f.hit), 'i'); return { text: line.replace(re, s.replace).replace(/\s{2,}/g, ' ').replace(/^\s+|\s+$/g, '').replace(/^[a-z]/, function (c) { return c.toUpperCase(); }), when: s.when || '' };
      }).filter(function (r) { return r.text && r.text.split(/\s+/).length >= 2 && r.text.toLowerCase() !== line.toLowerCase(); });
    });
    return { line: line, findings: out, ok: !out.some(function (f) { return f.severity === 'critical' || f.severity === 'major'; }) };
  }

  function round(x) { return x == null ? '—' : (Math.abs(x) >= 10 ? Math.round(x * 10) / 10 : Math.round(x * 100) / 100); }

  var api = { NUTRIENTS: NUT, NUTRIENT_LIST: NUTRIENTS.map(function (n) { return n[0]; }), SEV: SEV, SEV_ORDER: SEV_ORDER,
    evaluate: evaluate, score: score, status: status, parseLabelText: parseLabelText, checkLine: checkLine, convert: convert, nutrientKey: nutrientKey, norm: norm, num: num, slug: slug, round: round };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Engine = api;
})(typeof window !== 'undefined' ? window : this);
