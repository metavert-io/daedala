// Rebuild src/nodes/stars-bsc.js, the star catalogue daedala/nodes/stars draws, from the Yale Bright Star Catalogue (5th
// revised edition, Hoffleit and Warren 1991): every star's position (J2000), V magnitude and B-V colour in HR order, the
// proper names of the brightest, and the constellation figures (line pairs written here by Bayer and Flamsteed names,
// stored as HR numbers).
//
//   node scripts/stars-bsc.mjs <heasarc_bsc5p.tdat[.gz]>
//
// The catalogue's HEASARC copy (public: NASA's HEASARC, from the Astronomical Data Center's V/50):
//   https://heasarc.gsfc.nasa.gov/FTP/heasarc/dbase/tdat_files/heasarc_bsc5p.tdat.gz
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const file = process.argv[2];
if (!file) { console.error('usage: node scripts/stars-bsc.mjs <heasarc_bsc5p.tdat[.gz]>'); process.exit(2); }
let raw = readFileSync(file); if (file.endsWith('.gz')) raw = gunzipSync(raw);
const text = raw.toString('latin1');
const fields = text.match(/line\[1\] = (.*)/)[1].trim().split(/\s+/);
const rows = text.split('<DATA>')[1].split('<END>')[0].trim().split('\n').map(l => { const f = l.split('|'), o = {}; fields.forEach((k, i) => { o[k] = (f[i] ?? '').trim(); }); return o; });
const N = Math.max(...rows.map(r => +r.hr));
const ra = new Float32Array(N), dec = new Float32Array(N), vmag = new Int16Array(N).fill(32767), bv = new Int16Array(N).fill(32767);
const byName = new Map(), norm = s => s.replace(/\s+/g, '').toLowerCase();
for (const r of rows) {
  const k = +r.hr - 1;
  if (r.ra === '' || r.dec === '' || r.vmag === '') continue;
  ra[k] = +r.ra * Math.PI / 180; dec[k] = +r.dec * Math.PI / 180; vmag[k] = Math.round(+r.vmag * 100);
  if (r.bv_color !== '') bv[k] = Math.round(+r.bv_color * 100);
  // 'alt_name': an optional Flamsteed number, then Bayer letter (3), component (1), constellation (3): '21Alp Sco',
  // 'Mu 1Sco', '27    Sco'
  const a = r.alt_name; if (!a) continue;
  const m = a.match(/^(\d*)(.{3})(.)([A-Z][A-Za-z]{2})$/);
  if (!m) continue;
  const [, fl, letter, comp, con] = m;
  if (letter.trim()) {
    const key = norm(letter + comp + con);
    if (!byName.has(key)) byName.set(key, +r.hr);
    // 'Mu Sco' also finds Mu1 Sco (the first, usually the brighter, of a pair)
    const base = norm(letter + con);
    if (comp.trim() && !byName.has(base)) byName.set(base, +r.hr);
  }
  if (fl) byName.set(norm(fl + con), +r.hr);
}
const hrOf = name => { const h = byName.get(norm(name)); if (!h) throw new Error(`no star '${name}' in the catalogue`); return h; };

// ---- proper names (IAU names of the bright stars), by Bayer name
const PROPER = {
  Sirius: 'Alp CMa', Canopus: 'Alp Car', Arcturus: 'Alp Boo', Vega: 'Alp Lyr', Capella: 'Alp Aur', Rigel: 'Bet Ori', Procyon: 'Alp CMi',
  Betelgeuse: 'Alp Ori', Achernar: 'Alp Eri', Altair: 'Alp Aql', Aldebaran: 'Alp Tau', Antares: 'Alp Sco', Spica: 'Alp Vir', Pollux: 'Bet Gem',
  Fomalhaut: 'Alp PsA', Deneb: 'Alp Cyg', Regulus: 'Alp Leo', Castor: 'Alp Gem', Shaula: 'Lam Sco', Bellatrix: 'Gam Ori', Alnilam: 'Eps Ori',
  Alnair: 'Alp Gru', Alioth: 'Eps UMa', Dubhe: 'Alp UMa', Mirfak: 'Alp Per', Alkaid: 'Eta UMa', Sargas: 'The Sco', Menkalinan: 'Bet Aur',
  Polaris: 'Alp UMi', Alhena: 'Gam Gem', Peacock: 'Alp Pav', Mirzam: 'Bet CMa', Alphard: 'Alp Hya', Hamal: 'Alp Ari', Diphda: 'Bet Cet',
  Nunki: 'Sig Sgr', Alpheratz: 'Alp And', Mirach: 'Bet And', Kochab: 'Bet UMi', Rasalhague: 'Alp Oph', Algol: 'Bet Per', Almach: 'Gam And',
  Denebola: 'Bet Leo', Sadr: 'Gam Cyg', Schedar: 'Alp Cas', Caph: 'Bet Cas', Mizar: 'Zet UMa', Merak: 'Bet UMa', Phecda: 'Gam UMa',
  Megrez: 'Del UMa', Eltanin: 'Gam Dra', Rastaban: 'Bet Dra', Thuban: 'Alp Dra', Enif: 'Eps Peg', Markab: 'Alp Peg', Scheat: 'Bet Peg',
  Algenib: 'Gam Peg', Alphecca: 'Alp CrB', Albireo: 'Bet1Cyg', Tarazed: 'Gam Aql', Sheliak: 'Bet Lyr', Sulafat: 'Gam Lyr', Rasalgethi: 'Alp1Her',
  Kornephoros: 'Bet Her', Zubenelgenubi: 'Alp2Lib', Zubeneschamali: 'Bet Lib', Dschubba: 'Del Sco', Acrab: 'Bet1Sco', Kaus_Australis: 'Eps Sgr',
  Kaus_Media: 'Del Sgr', Kaus_Borealis: 'Lam Sgr', Ascella: 'Zet Sgr', Alnasl: 'Gam2Sgr', Sabik: 'Eta Oph', Unukalhai: 'Alp Ser',
  Izar: 'Eps Boo', Muphrid: 'Eta Boo', Porrima: 'Gam Vir', Vindemiatrix: 'Eps Vir', Deneb_Algedi: 'Del Cap', Dabih: 'Bet Cap',
  Sadalsuud: 'Bet Aqr', Sadalmelik: 'Alp Aqr', Alderamin: 'Alp Cep', Errai: 'Gam Cep', Mintaka: 'Del Ori', Alnitak: 'Zet Ori', Saiph: 'Kap Ori',
  Mira: 'Omi Cet', Menkar: 'Alp Cet', Hadar: 'Bet Cen', Rigil_Kentaurus: 'Alp1Cen', Acrux: 'Alp1Cru', Mimosa: 'Bet Cru', Gacrux: 'Gam Cru',
  Algieba: 'Gam1Leo', Zosma: 'Del Leo', Navi: 'Gam Cas', Ruchbah: 'Del Cas', Segin: 'Eps Cas', Sualocin: 'Alp Del', Rotanev: 'Bet Del',
};
const NAMES = {};
for (const [n, b] of Object.entries(PROPER)) NAMES[n.replace(/_/g, ' ')] = hrOf(b);

// ---- the figures: each a list of chains of Bayer/Flamsteed names (consecutive names joined by a line)
const FIG = {
  Sco: { name: 'Scorpius', chains: [['Bet1Sco', 'Del Sco', 'Pi Sco', 'Rho Sco'], ['Del Sco', 'Sig Sco', 'Alp Sco', 'Tau Sco', 'Eps Sco', 'Mu1Sco', 'Zet2Sco', 'Eta Sco', 'The Sco', 'Iot1Sco', 'Kap Sco', 'Lam Sco', 'Ups Sco']] },
  Sgr: { name: 'Sagittarius', chains: [['Gam2Sgr', 'Del Sgr', 'Lam Sgr', 'Phi Sgr', 'Sig Sgr', 'Tau Sgr', 'Zet Sgr', 'Eps Sgr', 'Gam2Sgr'], ['Eps Sgr', 'Del Sgr', 'Phi Sgr', 'Zet Sgr'], ['Lam Sgr', 'Mu Sgr'], ['Eps Sgr', 'Eta Sgr']] },
  CrA: { name: 'Corona Australis', chains: [['Eps CrA', 'Gam CrA', 'Alp CrA', 'Bet CrA', 'Del CrA', 'The CrA']] },
  Cyg: { name: 'Cygnus', chains: [['Alp Cyg', 'Gam Cyg', 'Eta Cyg', 'Bet1Cyg'], ['Iot2Cyg', 'Del Cyg', 'Gam Cyg', 'Eps Cyg', 'Zet Cyg']] },
  Lyr: { name: 'Lyra', chains: [['Alp Lyr', 'Eps1Lyr', 'Zet1Lyr', 'Alp Lyr'], ['Zet1Lyr', 'Bet Lyr', 'Gam Lyr', 'Del2Lyr', 'Zet1Lyr']] },
  Aql: { name: 'Aquila', chains: [['Zet Aql', 'Gam Aql', 'Alp Aql', 'Bet Aql'], ['Alp Aql', 'Del Aql', 'Lam Aql'], ['Del Aql', 'Eta Aql', 'The Aql'], ['Zet Aql', 'Eps Aql']] },
  UMa: { name: 'Ursa Major', chains: [['Eta UMa', 'Zet UMa', 'Eps UMa', 'Del UMa', 'Alp UMa', 'Bet UMa', 'Gam UMa', 'Del UMa'], ['Gam UMa', 'Chi UMa', 'Psi UMa', 'Mu UMa', 'Lam UMa'], ['Chi UMa', 'Nu UMa', 'Xi UMa'], ['Alp UMa', 'Ups UMa', 'Omi UMa'], ['Ups UMa', 'The UMa', 'Kap UMa', 'Iot UMa'], ['Bet UMa', 'Ups UMa']] },
  UMi: { name: 'Ursa Minor', chains: [['Alp UMi', 'Del UMi', 'Eps UMi', 'Zet UMi', 'Bet UMi', 'Gam UMi', 'Eta UMi', 'Zet UMi']] },
  Cas: { name: 'Cassiopeia', chains: [['Bet Cas', 'Alp Cas', 'Gam Cas', 'Del Cas', 'Eps Cas']] },
  Her: { name: 'Hercules', chains: [['Eps Her', 'Zet Her', 'Eta Her', 'Pi Her', 'Eps Her'], ['Zet Her', 'Bet Her', 'Gam Her'], ['Eps Her', 'Del Her', 'Alp1Her'], ['Eta Her', 'Sig Her', 'Tau Her'], ['Pi Her', 'Rho Her'], ['Del Her', 'Lam Her', 'Mu Her']] },
  Boo: { name: 'Bootes', chains: [['Alp Boo', 'Eps Boo', 'Del Boo', 'Bet Boo', 'Gam Boo', 'Rho Boo', 'Alp Boo'], ['Alp Boo', 'Eta Boo'], ['Alp Boo', 'Zet Boo']] },
  CrB: { name: 'Corona Borealis', chains: [['The CrB', 'Bet CrB', 'Alp CrB', 'Gam CrB', 'Del CrB', 'Eps CrB', 'Iot CrB']] },
  Oph: { name: 'Ophiuchus', chains: [['Alp Oph', 'Kap Oph', 'Del Oph', 'Eps Oph', 'Zet Oph', 'Eta Oph', 'Bet Oph', 'Alp Oph'], ['Eta Oph', 'The Oph'], ['Bet Oph', 'Gam Oph']] },
  Ser: { name: 'Serpens', chains: [['Bet Ser', 'Del Ser', 'Alp Ser', 'Eps Ser', 'Mu Ser'], ['Bet Ser', 'Gam Ser', 'Kap Ser', 'Bet Ser'], ['Nu Ser', 'Xi Ser', 'Eta Ser', 'The1Ser']] },
  Lib: { name: 'Libra', chains: [['Bet Lib', 'Alp2Lib', 'Sig Lib'], ['Bet Lib', 'Gam Lib', 'Ups Lib', 'Tau Lib'], ['Alp2Lib', 'Gam Lib']] },
  Peg: { name: 'Pegasus', chains: [['Alp Peg', 'Bet Peg', 'Alp And', 'Gam Peg', 'Alp Peg'], ['Alp Peg', 'Xi Peg', 'Zet Peg', 'The Peg', 'Eps Peg'], ['Bet Peg', 'Eta Peg', 'Pi Peg'], ['Bet Peg', 'Mu Peg', 'Lam Peg', 'Iot Peg', 'Kap Peg']] },
  And: { name: 'Andromeda', chains: [['Alp And', 'Del And', 'Bet And', 'Gam1And'], ['Bet And', 'Mu And', 'Nu And']] },
  Per: { name: 'Perseus', chains: [['Eta Per', 'Gam Per', 'Alp Per', 'Del Per', 'Eps Per', 'Xi Per', 'Zet Per'], ['Alp Per', 'Kap Per', 'Bet Per', 'Rho Per']] },
  Cep: { name: 'Cepheus', chains: [['Alp Cep', 'Bet Cep', 'Gam Cep', 'Iot Cep', 'Zet Cep', 'Alp Cep'], ['Bet Cep', 'Iot Cep'], ['Zet Cep', 'Del Cep']] },
  Dra: { name: 'Draco', chains: [['Bet Dra', 'Gam Dra', 'Xi Dra', 'Nu1Dra', 'Bet Dra'], ['Xi Dra', 'Del Dra', 'Eps Dra'], ['Del Dra', 'Zet Dra', 'Eta Dra', 'The Dra', 'Iot Dra', 'Alp Dra', 'Kap Dra', 'Lam Dra']] },
  Cap: { name: 'Capricornus', chains: [['Alp2Cap', 'Bet Cap', 'Psi Cap', 'Ome Cap', 'Zet Cap', 'Del Cap', 'Gam Cap', 'Iot Cap', 'The Cap', 'Alp2Cap']] },
  Aqr: { name: 'Aquarius', chains: [['Eps Aqr', 'Bet Aqr', 'Alp Aqr', 'Gam Aqr', 'Zet Aqr', 'Eta Aqr', 'Pi Aqr', 'Alp Aqr'], ['Alp Aqr', 'The Aqr', 'Lam Aqr', 'Del Aqr'], ['Lam Aqr', 'Phi Aqr', 'Psi1Aqr']] },
  Del: { name: 'Delphinus', chains: [['Alp Del', 'Bet Del', 'Del Del', 'Gam2Del', 'Alp Del'], ['Bet Del', 'Eps Del']] },
  Sge: { name: 'Sagitta', chains: [['Gam Sge', 'Del Sge', 'Alp Sge'], ['Del Sge', 'Bet Sge']] },
  Vul: { name: 'Vulpecula', chains: [['Alp Vul', '13 Vul']] },
  Vir: { name: 'Virgo', chains: [['Alp Vir', 'The Vir', 'Gam Vir', 'Del Vir', 'Eps Vir'], ['Gam Vir', 'Eta Vir', 'Bet Vir'], ['Alp Vir', 'Zet Vir', 'Del Vir']] },
  Leo: { name: 'Leo', chains: [['Eps Leo', 'Mu Leo', 'Zet Leo', 'Gam1Leo', 'Eta Leo', 'Alp Leo'], ['Gam1Leo', 'Del Leo', 'Bet Leo', 'The Leo', 'Alp Leo'], ['Del Leo', 'The Leo']] },
  Sct: { name: 'Scutum', chains: [['Alp Sct', 'Bet Sct', 'Eta Sct'], ['Alp Sct', 'Gam Sct']] },
  Equ: { name: 'Equuleus', chains: [['Alp Equ', 'Del Equ', 'Gam Equ']] },
  Lac: { name: 'Lacerta', chains: [['Alp Lac', 'Bet Lac']] },
  Ari: { name: 'Aries', chains: [['Alp Ari', 'Bet Ari', 'Gam1Ari']] },
  Tri: { name: 'Triangulum', chains: [['Alp Tri', 'Bet Tri', 'Gam Tri', 'Alp Tri']] },
  PsA: { name: 'Piscis Austrinus', chains: [['Alp PsA', 'Eps PsA', 'Iot PsA', 'Mu PsA', 'Bet PsA', 'Gam PsA', 'Del PsA', 'Alp PsA']] },
  Lup: { name: 'Lupus', chains: [['Alp Lup', 'Bet Lup', 'Del Lup', 'Gam Lup', 'Eta Lup'], ['Alp Lup', 'Zet Lup']] },
  CVn: { name: 'Canes Venatici', chains: [['Alp2CVn', 'Bet CVn']] },
  Com: { name: 'Coma Berenices', chains: [['Alp Com', 'Bet Com', 'Gam Com']] },
};
const FIGURES = {};
for (const [abbr, f] of Object.entries(FIG)) {
  const pairs = [];
  for (const ch of f.chains) for (let i = 1; i < ch.length; i++) pairs.push(hrOf(ch[i - 1]), hrOf(ch[i]));
  FIGURES[abbr] = { name: f.name, lines: pairs };
}

const b64 = a => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
const out = `// The Yale Bright Star Catalogue, 5th revised edition (Hoffleit and Warren 1991; public domain: the US government's
// Astronomical Data Center, distributed by NASA's HEASARC), packed for daedala/nodes/stars: every star in HR order (HR n
// is entry n - 1) with its J2000 right ascension and declination (radians, Float32), V magnitude and B-V colour (hundredths,
// Int16; 32767: not given, and a magnitude of 32767 marks the catalogue's few entries that are not stars). NAMES gives the
// HR numbers of the bright stars' proper names; FIGURES the constellation figures drawn for this package, as HR pairs.
// Made by scripts/stars-bsc.mjs from the catalogue; do not edit by hand.
export const BSC_COUNT = ${N};
export const BSC_B64 = {
  ra: '${b64(ra)}',
  dec: '${b64(dec)}',
  vmag: '${b64(vmag)}',
  bv: '${b64(bv)}',
};
export const NAMES = ${JSON.stringify(NAMES)};
export const FIGURES = ${JSON.stringify(FIGURES)};
`;
const dest = new URL('../src/nodes/stars-bsc.js', import.meta.url);
writeFileSync(dest, out);
console.log(`stars-bsc.js: ${N} entries, ${Object.keys(NAMES).length} names, ${Object.keys(FIGURES).length} figures, ${Object.values(FIGURES).reduce((s, f) => s + f.lines.length / 2, 0)} lines, ${(out.length / 1024).toFixed(0)} KB`);
