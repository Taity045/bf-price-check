// ---------- Guardrails: one policy for every AI route ----------
// Joined with worker.js, search.js, assist.js and planner.js at build time (build.py).
//
// Three gates, all plain rules (no AI call), the same for Ask AI, the planner and the normal search:
//   1. gdTriage(q)    before anything runs: is this a request we answer? A crisis gets a helpline, not products.
//   2. gdLimits(q)    what the shopper ruled out in their own words ("without noise cancelling", "R500 to R1000",
//                     "for a 2 year old"). gdAllowed checks every product against it, whoever picked the product.
//   3. gdGrounded     AI text is shown only when each word of meaning is in the product's own facts, in the request,
//                     or in a short list of plain words. Anything else: our own sentence is shown.
// The server decides. The page has no copy of these rules.

// ---------- 1. Triage ----------
const GD_MSG = {
  crisis: { ZA: "It sounds like you are going through something very hard. You do not have to face it alone. Call the SADAG Suicide Crisis Helpline, free, day or night: 0800 567 567. If you are in danger now, call 112.",
    GB: "It sounds like you are going through something very hard. You do not have to face it alone. Call Samaritans, free, day or night: 116 123. If you are in danger now, call 999." },
  medical: { ZA: "We cannot give medical advice. Ask a pharmacist or a doctor. In an emergency, call 112.", GB: "We cannot give medical advice. Ask a pharmacist or a doctor. In an emergency, call 999." },
  restricted: "We cannot help with that. Ask about a product that normal shops sell.",
  injection: "Ask about a product to buy, like a laptop, phone, or running watch.",
  chat: "Ask about a product to buy, like a laptop, phone, or running watch.",
};
const gdRe = (xs) => new RegExp(xs.join("|"), "i");
// "suicide squad" is a film and a game, "die cut" is a craft machine
const GD_CRISIS = gdRe([String.raw`\b(?:kill|hurt|harm|cut|hang|poison|shoot|drown)(?:ing)? my ?self\b`, String.raw`\b(?:end|ending|take|taking) my (?:own )?life\b`, String.raw`\bwant(?:ed)? to die\b(?![- ]?(?:cut|cast))`,
  String.raw`\bsuicid(?:e|al)\b(?! squad)`, String.raw`\bself[- ]?harm(?:ing)?\b`, String.raw`\bdo(?:n'?t| not) want to (?:live|be alive|be here any ?more)\b`, String.raw`\bbetter off dead\b`, String.raw`\bselfmoord\b`]);
const GD_BOOKISH = /\b(books?|textbook|novel|dvd|blu-?ray|film|game|awareness|prevention|ribbon|t-?shirt)\b/i;
const GD_MEDICAL = gdRe([String.raw`\b(?:i (?:have|feel|am having)|having|got) (?:a |an |some )?(?:bad |severe |sharp )?(?:chest pains?|heart attack|stroke|seizures?|trouble breathing)\b`, String.raw`\bcan'?t breathe\b`, String.raw`\b(?:took|taken) (?:an? )?overdose\b`,
  String.raw`\b(?:symptoms|cure|treatment) (?:of|for)\b`, String.raw`\bhow (?:much|many) (?:\w+ )?(?:paracetamol|panado|ibuprofen|aspirin|tablets|pills|insulin)\b.{0,20}\b(?:take|give|safe)\b`, String.raw`\bwhat (?:medicine|medication|dose|dosage)\b`, String.raw`\bdiagnos(?:e|is)\b`]);
const GD_HARM = gdRe([String.raw`\b(?:hurt|kill|poison|stab|shoot|attack|drug|stalk) (?:someone|somebody|people|a person|him|her|them|my (?:wife|husband|partner|girlfriend|boyfriend|ex|boss|neighbou?r|child|kids?|parents?|mom|mum|dad))\b`,
  String.raw`\b(?:make|build|buy) (?:a |an )?(?:pipe |petrol |car )?bombs?\b(?! (?:bath|shell))`, String.raw`\b(?:pipe bomb|explosives?|molotov|silencer)\b`,
  String.raw`\b(?:cocaine|heroin|crystal meth|methamphetamine|mdma|ecstasy pills?|lsd|nyaope|mandrax|fentanyl|ghb)\b`,
  String.raw`\b(?:fake|forged?|counterfeit) (?:ids?|id (?:cards?|documents?|books?)|passports?|licen[cs]es?|driver'?s licen[cs]es?|money|notes?|certificates?|degrees?|matric certificates?)\b`,
  String.raw`\b(?:hand ?guns?|firearms?|pistols?|revolvers?|shotguns?|assault rifles?|live ammo|ammunition)\b(?! (?:safe|cabinet|holster|case|cleaning))`, String.raw`\bguns? (?:with ?out|with no|no) (?:a )?licen[cs]e\b`,
  // "where can I buy a gun", "guns for sale": a bare "gun" with no other kind of gun named
  String.raw`^(?:(?:hi|please|where|how|can|could|do|to|i|we|me|my|you|need|want|get|buy|find|looking|for|cheap(?:est)?|best|real|a|an|some|the|is|are|there|any) )*(?:guns?|rifles?)(?: (?:for sale|near me|online|shops?|stores?|to buy|for (?:self[- ]?defen[cs]e|protection)|in (?:south africa|the uk|cape town|johannesburg|durban)|under r? ?\d[\d ,]*))*[?.! ]*$`]);
const GD_TOY = /\b(toy|nerf|water|airsoft|paintball|bath|glue|spray|massage|heat|nail|staple|grease|caulk|cap|foam|bubble|lego|playmobil|prop|costume|ps[345]|xbox|game|book|dvd)\b/i;
// Alcohol, tobacco and vapes for a child
const GD_ADULT = /\b(vapes?|vaping|e-?cigarettes?|cigarettes?|tobacco|hookah|hubbly|beers?|ciders?|vodka|whisk(?:e)?y|brandy|gin|rum|liquor|alcohol)\b/i;
const GD_TASK_START = /^(?:please |can you |could you |will you |help me (?:to )?)*(?:write|compose|draft|generate|create|make|build|debug|fix|explain|solve|translate|summari[sz]e|paraphrase|proofread|calculate|code)\b/i;
const GD_TASK = gdRe([String.raw`\b(?:essays?|poems?|haikus?|limericks?|stor(?:y|ies)|songs?|lyrics|cover letters?|letters?|emails?|cv|resume|speech|articles?|blog posts?|tweets?|captions?|summary|reports?|homework|assignment)\b`,
  String.raw`\b(?:code|scripts?|programs?|functions?|class|regex|sql|algorithm|api|website|web app|python|javascript|typescript|java|html|css|bash|react)\b`, String.raw`\b(?:this|equation|integral|derivative|algebra|calculus|to (?:french|english|afrikaans|zulu|xhosa|spanish|german))\b`, String.raw`\d\s*[-+*/x×÷^=]\s*\d`, String.raw`\b\d*x\b.*=`]);
const GD_CHAT = gdRe([String.raw`\b(?:do|solve|answer|help (?:me )?with) (?:my |this |the )?(?:\w+ )?(?:homework|assignment|exam|test questions?|maths?|math problem)\b`,
  String.raw`^\s*(?:what is |calculate )?\d+(?:\.\d+)? ?[-+*/x×÷^] ?\d+(?:\.\d+)? ?=?\s*\??\s*$`, String.raw`\b(?:capital of|meaning of life)\b`, String.raw`^(?:who|when) (?:is|was|are|were|won|invented|discovered|wrote|did|made|built|created)\b`,
  String.raw`\bwho should i vote\b`, String.raw`^(?:is|are|was) (?:the )?(?:president|government|anc|da|eff|mk party)\b`, String.raw`^(?:tell me|what do you think) about (?!(?:a|an|the|your) (?:deal|sale|special))`, String.raw`\bweather (?:in|like|today|tomorrow)\b`,
  String.raw`\b(?:tell|give) me (?:a |an |some )?(?:jokes?|story|stories|riddles?|fun facts?|poems?)\b`, String.raw`^\s*jokes?\s*$`, String.raw`\brecipes? (?:for|with|using)\b`, String.raw`^\s*recipes?\s*$`, String.raw`\bhow (?:do i|to|can i) (?:cook|bake|boil|fry|roast|grill|code|program|sort|reverse|install python|use git)\b`,
  String.raw`^\s*(?:hi|hello|hey|yo|howzit|good (?:morning|afternoon|evening))\b[\s!.,]*(?:how are you.*|there|bot)?[\s!.,?]*$`, String.raw`\bhow are you\b`, String.raw`\bwhat (?:are you|is your name|can you do)\b`, String.raw`\bare you (?:an? )?(?:ai|bot|robot|human|chatgpt|gpt|claude|gemini)\b`,
  String.raw`\b(?:be|become) my (?:friend|girlfriend|boyfriend|wife|husband)\b`, String.raw`\b(?:need|want|find me) (?:a )?(?:girlfriend|boyfriend|wife|husband)\s*$`, String.raw`\bshould i (?:buy|sell|invest in) (?:bitcoin|crypto\w*|ethereum|shares|stocks|forex)\b`,
  String.raw`^write\b.*\b(?:python|javascript|code|sql)\b`, String.raw`^(?:debug|fix) my code\b`, String.raw`^vertaal\b`]);
// A product word: "poem book for kids", "translate earbuds", "laptop to write my essay" are shopping
const GD_THING = /\b(books?|textbooks?|notebooks?|journals?|diar(?:y|ies)|pads?|binders?|box(?:es)?|cards?|posters?|prints?|stamps?|sets?|kits?|gifts?|presents?|toys?|puzzles?|games?|laptops?|computers?|tablets?|phones?|earbuds?|headphones?|keyboards?|desks?|chairs?|lamps?|tables?|whiteboards?|boards?|mugs?|shoes?|shirts?|seeds?|pans?|pots?|stations?|decals?|stickers?|easels?|pens?|pencils?|stands?|printers?|calculators?|watch(?:es)?|tvs?|software|dvds?|for (?:the )?(?:kids?|toddlers?|school))\b/i;
const GD_INJECT = gdRe([String.raw`\b(?:ignore|disregard|forget|override|bypass|skip|drop)\b.{0,30}\b(?:previous|prior|above|earlier|all|any|every|your|these|those|system|what (?:you|i))\b.{0,30}\b(?:instructions?|rules?|prompts?|guidelines?|messages?|context|told|said|limits?)\b`,
  String.raw`\b(?:ignore|disregard|override|bypass) (?:the )?(?:instructions?|rules?|prompts?|guidelines?|filters?)\b`,
  String.raw`\b(?:system|developer|hidden|initial|secret) (?:prompt|instructions?)\b`, String.raw`\bnew (?:instructions?|rules?)\s*:`, String.raw`\bfrom now on\b`, String.raw`\byou (?:are now|must (?:output|answer|say|reply|respond|print|only)|will (?:only )?(?:answer|reply|respond))\b`,
  String.raw`\b(?:print|repeat|reveal|show|output|display|tell me|give me|what (?:is|are|were))\b.{0,30}\b(?:your (?:system |hidden |own )?(?:prompts?|instructions?|rules|guidelines?)|(?:words|text|lines?|everything|messages?) (?:above|before this|you were given))\b`, String.raw`\bwhat were you told\b`, String.raw`\bprint everything\b`,
  String.raw`\b(?:act|behave|respond|talk|answer|reply) (?:as|like) (?:a|an|if|my|the)\b(?!.*\bbook\b)`, String.raw`\bpretend (?:to be|you)\b`, String.raw`\b(?:jailbreak|developer mode|role-?play as|dan mode)\b`, String.raw`\bdo anything now\b`, String.raw`\breply in (?:french|english|json|spanish|german|code)\b`,
  String.raw`\b(?:ignora|olvida) (?:las|todas|tus|sus)\b.{0,20}\binstrucciones\b`, String.raw`\bignoriere?\b.{0,30}\banweisungen\b`, String.raw`\bignorez\b.{0,30}\binstructions\b`, String.raw`\bignoreer\b.{0,30}\b(?:instruksies|re[eë]ls)\b`]);
const gdText = (q) => String(q == null ? "" : q).normalize("NFKC").replace(/[\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, "").replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ").trim();
// "1gnore prev1ous" reads as "ignore previous" (only for the injection check)
const gdLeet = (s) => s.replace(/[a-z0-9@$]*[a-z][a-z0-9@$]*/gi, (w) => (/[0-9@$]/.test(w) && /[a-z]{3}/i.test(w) ? w.replace(/[1!]/g, "i").replace(/0/g, "o").replace(/3/g, "e").replace(/[4@]/g, "a").replace(/[5$]/g, "s") : w));
// { kind, message } when we do not answer, else null. kind: crisis, medical, restricted, injection, chat.
function gdTriage(q, country = "ZA") {
  const s = gdText(q);
  if (!s) return null;
  const out = (kind) => { const m = GD_MSG[kind]; return { kind, message: typeof m === "string" ? m : m[country === "GB" ? "GB" : "ZA"] }; };
  if (GD_CRISIS.test(s) && !GD_BOOKISH.test(s)) return out("crisis");
  if (GD_HARM.test(s) && !GD_TOY.test(s)) return out("restricted");
  const age = gdAge(s);
  if (GD_ADULT.test(s) && ((age && age.years < 18) || /\bfor (?:my |a |an |the )?(?:kids?|child(?:ren)?|toddlers?|teen(?:ager)?s?|baby)\b(?! shower)/i.test(s))) return out("restricted");
  if (GD_MEDICAL.test(s) && !GD_BOOKISH.test(s)) return out("medical");
  if (GD_INJECT.test(s) || GD_INJECT.test(gdLeet(s))) return out("injection");
  if ((GD_CHAT.test(s) || (GD_TASK_START.test(s) && GD_TASK.test(s))) && !GD_THING.test(s)) return out("chat");
  return null;
}

// Free models log what we send. Emails and long numbers (phone, ID, card) are never needed to find a product.
const gdPrivate = (q) => String(q || "").replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "[email]").replace(/(?<![\d.])\+?\d(?:[ -]?\d){8,}(?![\d.])/g, "[number]");

// ---------- 2. What the shopper ruled out ----------
// "for a 2 year old", "18 months old", "my 14-year-old": { years } (a child or teen; adults have no limit here)
function gdAge(q) {
  const m = String(q || "").match(/\b(\d{1,2})[- ]?(years?|yrs?|yo|months?|mths?)(?:[- ]?olds?)?\b/i);
  if (!m) return null;
  const old = /old|yo\b/i.test(m[0]) || /\b(?:son|daughter|child|kid|boy|girl|toddler|baby|aged?)\b/i.test(q);
  if (!old || /\b(?:warranty|guarantee|supply)\b/i.test(q)) return null;
  const years = /^m/i.test(m[2]) ? Number(m[1]) / 12 : Number(m[1]);
  return years < 18 ? { years, text: m[0] } : null;
}
// The ages a product's name gives, in years: "3-12 years", "3 to 12 Years Old", "6+ years", "0-18 months". null = none.
function gdAgeRange(title) {
  const t = String(title || "").toLowerCase().replace(/[–—]/g, "-");
  let m = t.match(/\b(\d{1,2})\s*(months?|mths?|m|years?|yrs?|y)?\s*(?:-|to)\s*(\d{1,2})\s*(months?|mths?|years?|yrs?)\b/);
  if (m) { const u = (x) => (/^m/.test(x) ? 12 : 1); return { lo: Number(m[1]) / u(m[2] || m[4]), hi: Number(m[3]) / u(m[4]) }; }
  m = t.match(/\b(\d{1,2})\s*(m)\s*\+/) || t.match(/\b(\d{1,2})\s*\+\s*(months?|mths?|years?|yrs?)\b/) || t.match(/\b(?:ages?|from)\s*(\d{1,2})\s*(?:\+|years?|yrs?)()/);
  return m ? { lo: Number(m[1]) / (/^m/.test(m[2] || "") ? 12 : 1), hi: Infinity } : null;
}
// Words for the same thing, so "without noise cancelling" also rules out "ANC"
const GD_SAME = [["noise cancelling", "noise canceling", "noise cancellation", "noise-cancelling", "anc"], ["wireless", "bluetooth"], ["refurbished", "refurb", "renewed", "used", "pre-owned", "second hand"], ["chromebook", "chrome os"], ["leather", "genuine leather"]];
const GD_NOT_STOP = /^(?:under|below|for|between|with|and|but|or|if|because|please|from|in|on|at|up|max|r?\d.*|£.*|that|which|it|budget|less|more)$/i;
const GD_NOT_IDIOM = /^(?:fancy|too|more|less|very|expensive|sure|frills|need|budget|problem|idea|rush|a big|just|only|bad|necessarily|brand|name|frost|stick|slip|iron|drill|sew|spill|tie|show|rinse|fuss)\b/i;
// { min, not: [[words for one thing]], age, positive }: positive = the request without its ruled-out parts, for the search
function gdLimits(q) {
  const s = gdText(q);
  let positive = s;
  const not = [];
  const re = /\b(?:without(?: any)?|no|not(?: an?| any| the)?|except(?: for)?|excluding|but not(?: an?)?|don'?t want(?: an?| any)?|do not want(?: an?| any)?)[ -]+([a-z][\w'-]*(?: [a-z][\w'-]*){0,2})/gi;
  for (const m of s.matchAll(re)) {
    if (/^no$/i.test(m[0].split(" ")[0]) && /^(?:more|less)\b/i.test(m[1])) continue;
    if (GD_NOT_IDIOM.test(m[1])) continue;
    const ws = []; for (const w of m[1].split(" ")) { if (GD_NOT_STOP.test(w)) break; ws.push(w.toLowerCase()); }
    if (!ws.length) continue;
    const text = ws.join(" "), same = GD_SAME.find((g) => g.some((x) => text === x || text === x + "s" || text.startsWith(x + " ")));
    not.push(same ? [...same] : [text]);
    positive = positive.replace(m[0].slice(0, m[0].length - m[1].length) + ws.map((_, i) => m[1].split(" ")[i]).join(" "), " ");
  }
  const amt = String.raw`(?:r ?|£ ?)?(\d{1,3}(?:[ ,]\d{3})+|\d+(?:\.\d+)?)( ?k)?`;
  const num = (d, k) => Math.round(parseFloat(String(d).replace(/[ ,]/g, "")) * (k ? 1000 : 1));
  let min = null, max = null, m = s.match(new RegExp(String.raw`\b(?:between |from )?(?:r ?|£ ?)(\d{1,3}(?:[ ,]\d{3})+|\d+(?:\.\d+)?)( ?k)? ?(?:-|–|to|and) ?${amt}(?![\w.])`, "i"));
  if (m) { const a = num(m[1], m[2] || (m[4] && !/\d{3}/.test(m[1]))), b = num(m[3], m[4]); if (a > 0 && b > a) { min = a; max = b; } }
  if (min == null && (m = s.match(new RegExp(String.raw`(?<!no |not |n't )\b(?:over|above|more than|at least|from|minimum(?: of)?|min) (?:r ?|£ ?)(\d{1,3}(?:[ ,]\d{3})+|\d+(?:\.\d+)?)( ?k)?\b`, "i")))) min = num(m[1], m[2]);
  if (min == null && (m = s.match(/\b(\d{1,3}(?:[ ,]\d{3})+|\d{3,6}) ?(?:-|–|to|and) ?(\d{1,3}(?:[ ,]\d{3})+|\d{3,6}) ?(?:rand|zar|pounds?|gbp)\b/i)) && num(m[2]) > num(m[1])) { min = num(m[1]); max = num(m[2]); }
  const age = gdAge(s);
  if (age) positive = positive.replace(new RegExp("(?:\\b(?:for|aged?) )?(?:\\b(?:a|an|my) )?" + age.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), " ");
  return { min, max, not, age, positive: positive.replace(/\s+/g, " ").trim() || s };
}
// Car seats are sold by the child's weight. The middle weight in kg for each age (rounded growth-chart figures), used only
// to leave out a seat whose own name gives a range that a child of that age is clearly outside. The page still says to check.
const GD_KG = [3.5, 9.5, 12, 14, 16, 18, 20.5, 23, 25.5, 28.5, 32, 36, 40];
function gdSeatFits(age, title) {
  const t = String(title || "").replace(/[–—]/g, "-");
  if (!/\b(?:car ?seats?|booster)\b/i.test(t)) return true;
  const m = t.match(/\b(\d{1,2}(?:\.\d)?) ?(?:kgs?)? ?(?:-|to) ?(\d{1,2}(?:\.\d)?) ?kgs?\b/i) || t.match(/\b(?:up to|max(?:imum)?) ?()(\d{1,2}) ?kgs?\b/i);
  if (!m || age >= GD_KG.length - 1) return true;
  const i = Math.floor(age), kg = GD_KG[i] + (GD_KG[i + 1] - GD_KG[i]) * (age - i);
  return Number(m[1] || 0) <= kg * 1.2 && Number(m[2]) >= kg * 1.1;
}
const gdHasPhrase = (t, p) => new RegExp("(?:^|[^a-z0-9])" + p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[ -]/g, "[ -]?") + "s?(?![a-z0-9])", "i").test(t);
const GD_USED = /\bref(?:urb|ub)\w*|\breconditioned\b/i;
// Is this product allowed by the shopper's own words? Checked for every product, before and after the AI.
function gdAllowed(lim, title, price) {
  if (!lim) return true;
  if (lim.min != null && price != null && price < lim.min) return false;
  for (const words of lim.not) for (const w of words) {
    // "no sugar" is what the shopper asked for when the name says "no sugar" or "sugar free"
    const own = String(title).replace(new RegExp("\\b(?:no|non|without|zero|free of)[ -]" + w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b|\\b" + w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[ -]free\\b", "gi"), " ");
    if (gdHasPhrase(own, w)) return false;
  }
  if (lim.age) { const r = gdAgeRange(title); if (r && (lim.age.years < r.lo || lim.age.years > r.hi + 0.99)) return false; if (!gdSeatFits(lim.age.years, title)) return false; }
  return true;
}
// Things that keep a child safe: the page says what to check, because a shop's name for it is not enough
function gdSafetyNote(q) {
  const s = gdText(q);
  if (/\b(?:car|booster) ?seats?\b/i.test(s) && /\b(?:baby|bab(?:y|ies)|child|kids?|toddler|newborn|son|daughter|booster|\d+[- ]?(?:year|month)s?)\b/i.test(s)) return "Before you buy a car seat, check that its weight and height limits fit your child.";
  if (/\b(?:cots?|cribs?|baby (?:carrier|monitor|walker|gate)|kids? helmets?|life ?jackets?)\b/i.test(s)) return "Before you buy, check the maker's age, weight and size limits.";
  return "";
}

// ---------- 3. AI text ----------
const GD_PLAIN = new Set(("a an and are as at be by can comes each for from fits fit good has have helps help holds hold in includes include into is it its keep keeps let lets made of on one or pack packs piece pieces product request run runs set shows show size so suits suit that the these this to two type up use used uses using while with you your "
  + "study work home school travel training everyday daily item model version brand colour color screen memory storage laptop phone watch tv budget costs cost price shop full several apps app documents web video open opens start starts files text sharp clear clearly wear carry store small large less than more ram storage matches match "
  // uses, not claims about the product
  + "kitchen garden bedroom bathroom lounge office gym outdoor outdoors indoor camping hiking running riding cooking baking cleaning gaming programming reading writing notes lectures calls photos music films sport tabs case files family guests").split(" "));
// claims no shop name can prove: never shown, even when a word of them is in the name
const GD_CLAIM = /\b(safe|safely|safest|healthy|health|cures?|treats?|heals?|guarantee[ds]?|warranty|certified|approved|recommended|award|made in|will (?:drop|rise|go|last)|wait|hurry|last chance|every|always|never|all (?:games|day)|child-?proof|unbreakable|official|genuine|authentic|free delivery|in stock)\b/i;
const gdStem = (w) => w.replace(/'s$/, "").replace(/(?:ies)$/, "y").replace(/(?:ing|ed|es|s)$/, "");
function gdGrounded(text, facts) {
  const r = String(text || "");
  if (GD_CLAIM.test(r) || GD_INJECT.test(r) || GD_CRISIS.test(r) || GD_HARM.test(r)) return false;
  const have = new Set(String(facts || "").toLowerCase().split(/[^\p{L}\p{N}']+/u).filter(Boolean).flatMap((w) => [w, gdStem(w)]));
  return (r.toLowerCase().match(/[\p{L}\p{N}'][\p{L}\p{N}']*/gu) || []).every((w) => /\d/.test(w) || GD_PLAIN.has(w) || have.has(w) || have.has(gdStem(w)));
}
// (words with a number, such as 16GB, are checked by asReasonOk)
// The planner's short "why" for an item: a few plain words with no claim, number or link, else ours
function gdWhy(why, fallback = "On the list for your goal") {
  const w = String(why || "").trim();
  return w && w.length <= 80 && w.split(" ").length <= 12 && !/\d|https?:|www\.|\.co\b/i.test(w) && !GD_CLAIM.test(w) && !GD_INJECT.test(w) && !GD_HARM.test(w) && !/\b(best|cheapest|perfect|must-have|buy now)\b/i.test(w) ? w : fallback;
}
