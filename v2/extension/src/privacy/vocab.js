// Vocabulary used to avoid treating ordinary words / Scouting terms as personal names.
const words = (s) => new Set(s.split(/\s+/).filter(Boolean));

// Rank / badge / program vocabulary. A Scout can be named "Star" or "Life"; these words are only treated
// as names inside a name column or as part of a full multi-word name match.
export const PROTECTED = words(`
scout tenderfoot second first class star life eagle palms palm bronze gold silver arrow light lion tiger wolf bear
webelos cub bobcat crossover venture ranger pioneer apprentice discovery pathfinder summit trailman ordeal brotherhood
vigil rank badge merit award awards patrol troop pack crew ship den unit council district camp camping hiking
cooking swimming citizenship communication communications family finances leadership first-aid aid emergency
preparedness environmental sustainability fitness nature safety sports art astronomy canoeing climbing fishing
fingerprinting archery rifle shotgun orienteering geocaching signaling sculpture pioneering scouter scoutmaster
cubmaster committee chair chairman adult youth leader member position requirement requirements board review conference
boy girl scouts scouting adventure adventures elective electives required complete completed approved pending
`);

export const COMMON = words(`
the and for with from this that these those have has had are was were been being will would shall should could may might
must can not but or nor yet so if then than too very just also only own same such some any all each every both few more
most other another into onto over under again further once here there when where why how what which who whom whose
about above after before below between during through up down out off in on at by to of as is it its be do does did
done get got make made take taken give given go went gone come came see seen know known think thought say said tell told
ask asked use used find found work worked call called try tried need needed feel felt become became leave left put keep
kept let begin began show shown hear heard play played run ran move moved live lived believe hold held bring brought
happen happened write wrote provide sit stand lose lost pay paid meet met include included continue set learn learned
change led understand watch follow stop create speak read allow add spend grow open walk win offer remember love
consider appear buy wait serve die send expect build stay fall cut reach kill remain
new old good great high small large next early young important public bad same able free sure real best better
true whole open late hard long little big full special easy clear recent certain personal low possible
white black red blue green yellow orange brown purple pink grey gray
january february march april may june july august september october november december
monday tuesday wednesday thursday friday saturday sunday today tomorrow yesterday week month year years day days time
name names date dates status total count number none unknown null undefined empty page table row column report list
summary details view edit save cancel search filter select all active inactive pending approved complete incomplete
male female street avenue road drive lane court place park lake river hill mountain valley church school
page pages home help login logout menu next previous back forward submit reset print export import download upload
rank ranks advancement advancements progress history roster calendar events event activity activities
`);

// Words that mean "this cell is not a person".
export const NOT_A_NAME = words(`
total totals none n/a na unknown tbd tba null undefined empty average avg count sum all name names member members
scout scouts youth adult adults leader leaders participant participants troop pack crew
`);

export const NAME_PREFIXES = words(`mr mrs ms miss mx dr rev fr coach scout scouter scoutmaster cubmaster sm asm cm acm mrs. mr. ms. dr.`);
export const NAME_SUFFIXES = words(`jr sr ii iii iv v esq phd md`);
export const SURNAME_PARTICLES = words(`van von de del della der den di da la le st bin al el du dos das`);

export function fold(s) {
  return String(s).normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
}
export const isCommonWord = (t) => COMMON.has(fold(t));
export const isProtected = (t) => PROTECTED.has(fold(t));

// ---------------------------------------------------------------------------------------------
// Conservative-by-default additions (privacy review round 2).
// ---------------------------------------------------------------------------------------------

// Column headers whose EVERY word is in this set are "clearly non-personal"; all other columns are treated
// as sensitive (their cells go through name discovery).
export const SAFE_HEADER_WORDS = words(`
rank ranks status merit badge badges requirement requirements req reqs date dates completed complete earned started start
end ended count counts total totals number no # version hours nights miles days progress percent % expires expiration
expiry age year month id pid bsa award awards level of the due patrol den
`);
export function isSafeHeader(h) {
  const ws = fold(String(h || '')).split(/[^a-z0-9#%]+/).filter(Boolean);
  return ws.length > 0 && ws.every((w) => SAFE_HEADER_WORDS.has(w));
}

// Headers that denote a PERSON (single-token cells there are treated as names).
export const PERSON_HEADER = /name|scout|member|participant|youth|adult|leader|counsel|approv|parent|guardian|contact|sign|instruct|mentor|coach|review|advis|emergency|reported|submitted|assigned|owner|\bby\b|\bmom\b|\bdad\b|mother|father|sponsor|chair|master|scouter|volunteer|committee|teacher|sibling|brother|sister/i;
export const ADULT_COLUMN = /adult|leader|parent|guardian|volunteer|scouter|committee|scoutmaster|cubmaster|counsel|approv|contact|instruct|sign|mentor|coach|review|advis|emergency|sponsor|chair|mom|dad|mother|father|master/i;

// Words that are capitalised in ordinary page text but are not names (headings, UI, program words).
export const NOT_NAME_WORDS = words(`
hello hi hey dear welcome thanks thank please greetings goodbye
scoutbook dashboard overview profile profiles settings account accounts home help support contact about terms privacy
policy policies guide guides safe protection training ypt bsa america scouting boy girls cub cubs sea base order
youth protection requirement requirements handbook handbooks reports report roster rosters unit units charter
registration renewal renewals recharter payment payments invoice invoices fee fees dues transfer transfers
leaders leader parent parents guardian guardians counselor counselors counsellor mom mother dad father grandma grandpa
aunt uncle sibling sister brother mr mrs ms miss dr sir coach contact emergency approved signed submitted reviewed
reported by on of the and for to with from in at
pinewood derby klondike jamboree philmont camporee campout outing meeting meetings minutes agenda
notes note comments comment description descriptions title titles type types category categories location locations
yes no true false ok okay none unknown
today tomorrow yesterday this last next previous current upcoming recent
mobile desktop web app login logout signin signout sign
headings heading
`);

// First names that are also ordinary words: replaced only when CAPITALISED (and never act as sentence breakers).
export const NAME_LIKE_COMMON = words(`
will mark grace hope faith joy rose drew bill pat rob jack rick dick art bob sue ray june april may august summer dawn
amber ruby lily daisy violet ivy wade dean earl frank gene glen guy herb jay jean jesse jim kit lance lane miles pierce
reed rich rue sandy skip stone tag ward wes young case chase clay cliff dale dawn eve gail hunter jordan kelly lee max
neil penny sky storm sunny wayne bay brook carol chance crystal dee holly jade jasper joan king lark lou mac
`);

// Nickname groups (case-insensitive): if any member is a discovered first name, the others are redacted when capitalised.
export const NICKNAME_GROUPS = [
  'william will willy willie bill billy liam', 'robert rob robbie bob bobby bert', 'richard rick ricky rich dick', 'james jim jimmy jamie jimmie',
  'john johnny jon jack jonny', 'jonathan jon jonny nathan', 'michael mike mikey mick micky', 'thomas tom tommy', 'charles charlie chuck chas',
  'christopher chris kit', 'daniel dan danny', 'matthew matt matty', 'joseph joe joey', 'benjamin ben benny benji', 'nicholas nick nicky',
  'samuel sam sammy', 'alexander alex xander alec', 'elizabeth liz lizzie beth betty eliza libby', 'katherine catherine kate katie kathy kat kitty',
  'jennifer jen jenny', 'margaret maggie meg peggy marge', 'patrick pat paddy', 'patricia pat patty trish', 'andrew andy drew', 'anthony tony',
  'edward ed eddie ted teddy ned', 'theodore ted teddy theo', 'timothy tim timmy', 'steven stephen steve stevie', 'zachary zach zack zak',
  'jacob jake jakey', 'joshua josh', 'david dave davey davy', 'abigail abby abbie', 'rebecca becky becca', 'susan sue susie suzy', 'deborah deb debbie',
  'ronald ron ronnie', 'donald don donnie', 'kenneth ken kenny', 'lawrence larry', 'gregory greg', 'jeffrey jeff', 'frederick fred freddie',
  'henry hank harry', 'walter walt wally', 'victoria vicky tori', 'alexandra alex lexi', 'madeline maddie maddy', 'amanda mandy', 'olivia liv livvy',
  'isabella isabel bella izzy', 'sophia sophie', 'emily em emmy', 'jessica jess jessie', 'nathaniel nate nathan', 'phillip philip phil',
];
const NICK = new Map();
for (const g of NICKNAME_GROUPS) { const m = g.split(' '); for (const a of m) { if (!NICK.has(a)) NICK.set(a, new Set()); for (const b of m) if (a !== b) NICK.get(a).add(b); } }
export const nicknamesOf = (first) => [...(NICK.get(fold(first)) || [])];

// Words that introduce a person: label -> kind. A capitalised run right after one is a name even if it is a single token.
export const LABEL_KIND = new Map(Object.entries({
  name: 'Scout', welcome: 'Adult', dear: 'Adult', parent: 'Adult', parents: 'Adult', guardian: 'Adult', mom: 'Adult', mother: 'Adult', dad: 'Adult',
  father: 'Adult', contact: 'Adult', leader: 'Adult', counselor: 'Adult', counsellor: 'Adult', scoutmaster: 'Adult', cubmaster: 'Adult', instructor: 'Adult',
  mr: 'Adult', mrs: 'Adult', ms: 'Adult', miss: 'Adult', dr: 'Adult', coach: 'Adult', mentor: 'Adult', grandma: 'Adult', grandpa: 'Adult', aunt: 'Adult', uncle: 'Adult',
  approved: 'Adult', signed: 'Adult', scout: 'Scout', youth: 'Scout', member: 'Scout', participant: 'Scout', hello: 'Adult', hi: 'Adult', hey: 'Adult', by: 'Adult',
}));

// Ordinary words that are also common surnames: accepted as the LAST token of a name run ('Rae Park', 'Will Young').
export const SURNAME_LIKE = words(`
park young hill hall stone wood woods field fields king lane long little good strong best free white black green brown gray grey
fox wolf bell cook baker miller hunt price mason rice lake river rivers bush ford banks bird rose lee case chase cross day dean
fish fisher frost gold gordon hart hayes hope joy lamb love marsh moon moore north nash pace page parker pearl powers rich ross
sand sands sharp short small snow sparks spring summers swift wells west wise wolfe wright grant mark
`);

// ALL-CAPS tokens that are acronyms / abbreviations, not names. Any OTHER all-caps word is treated like a capitalised name token.
export const KNOWN_ACRONYMS = words(`
BSA YPT SPL ASPL PLC GSS GTA SM ASM CM ACM CC COR IH UC OA STEM CPR AED MB MBC BOR SMC EDGE NYLT NESA PDF URL FAQ USA US UK
AM PM ID OK NA TBD TBA DOB PID RSVP LDS UMC VFW LLC INC PTA PTO HQ ASAP FYI ETC EST CST MST PST EDT CDT MDT PDT UTC GMT
II III IV VI VII VIII IX XI XII PL APL QM SA JASM TC DC DE BALOO IOLS ILST NYLT WFA CORE ILS
AL AK AZ AR CA CO CT FL GA HI IA IL IN KS KY LA MA MD ME MI MN MO MS MT NC ND NE NH NJ NM NV NY OH OR PA RI SC SD TN TX UT VA VT WA WI WV WY
`.replace(/'/g, ''));

// Extra lowercase words that are fine in Scouting pages (the general list is in wordlist.js).
export const SCOUT_LOWER = words(`
dob mentor scoutbook scouting scouter scouters troop troops patrol patrols tenderfoot webelos arrowhead eagle campout campouts campfire jamboree
philmont camporee klondike pinewood derby pdf html http https www org com gov edu url app login username password email phone
mb mbs rsvp oa bsa ypt spl aspl plc sm asm cm acm eagle lifescout merit badge badges requirement requirements counselor counselors
quorum nominations nominee nominees election elections ballot ballots roundtable unit units charter recharter cubmaster scoutmaster committee crossover bobcat wolf bear lion tiger arrow
`);
