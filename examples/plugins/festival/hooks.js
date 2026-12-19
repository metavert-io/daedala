import {lexicon,typeAt} from './typography.js';
import {clamp} from './music.js';

// A positive list for the stage. Every word in a lyric line must pass
// before we split it into pages. Do not splice around an unreviewed token.
// The final wall and monitor also validate exactly what they're given.
const tokens=str=>str.trim().split(/\s+/);
const approved=new Set([...Object.values(lexicon).flat().map(x=>x.replaceAll('-','')),...tokens(`
 AIR ALONE AMONG ANGEL ANIMALS ANSWER APART ARM ARMS ART ATTENTION AUTUMN AWAKE
 BACK BAD BAND BASS BEACH BEAT BEATS BEAUTIFUL BEAUTY BEGIN BEST BETTER BIG BIRD BIRDS
 BLACK BLIND BLOSSOM BODY BOLD BOUNCE BOY BOYS BRAVE BREATHE BRING BROKEN BROTHER
 BUILD BURNING CALL CALLING CAME CHANGE CITY CLEAN CLEAR CLOUD CLOUDS CHASE CLOSE
 COMING COOL COUNT CRAZY CROSS CRY DANCE DANCING DARK DAWN DAY DAYS DIAMOND DOWN
 DREAMS DRUM DRUMS EARTH EASY END ENOUGH EVIL EVERYBODY EVERYONE EVERYTHING EYES
 FACE FAMILY FAST FASTER FEELING FIND FIRST FLOWERS FOREVER FREE FRIEND FRIENDS FULL
 GAME GIRL GIRLS GIVE GO GOING GONE GOOD GREAT GREEN GROUND GROW GROWING HAPPY
 HARD HEAR HEART HEARTS HEAVEN HELP HOLDING HOME HOPE HOT HOURS HOUSE HUMAN
 INSIDE KEEP KEY KITTY KNOW LAND LAST LATE LAUGH LEAVE LIFE LIKE LIGHTS LISTEN LIVE
 LIVING LONG LOOK LOOKING LOSE LOVING LOW LUCK MAGIC MAIN MAN MANY MIND MISS MONEY
 MUSIC NAME NEVER NEW NEXT NIGHT NOBODY NOTHING ONLY OWN PARTY PASS PEOPLE PLACE
 PLAY POWER PROUD READY REAL REASON RED REMEMBER RIGHT ROAD ROCK ROUND RUNNING
 SAME SAVE SAY SEE SET SHOW SIDE SKY SMILE SONG SOUND SOUL SPEAK STAR STARS START
 STOP STORY STREET STRONG SUMMER SUN SWEET TAKE TALK TELL THINK THROUGH TODAY
 TOMORROW TONIGHT TOP TOWN TRUE TRY TRYING TURN WAITING WALK WANT WANTED WAY
 WHITE WIN WISH WITHOUT WOMAN WORD WORDS WORK WORLD YEAH YOUNG YEARS YELLOW YOURS
 AGAINST BABY BOOM BRIDGE CAT CATS CHANCE CHEERS DAYTIME DREAMING ENCORE FEAR
 FIREWORKS FOREST GARDEN GHOSTS HEY HIGHWAY JAZZ JUMPING KIDS LITTLE OCEANS PATH
 POP RACING RIDE RHYTHM ROCKS SILVER SISTERS SNOW SOUNDS SPARK SPRING STAGE STORM STUFF THUNDER THUNDERSTRUCK
 ANOTHER ANYMORE BAG BANDS BANK BECKON BEGGIN BEND BLESSING BLOCK BOND BRACE BUCKS
 CAR CASH CHECKS CHILL CHILLIN CLUB COUPLE CRASH CREW CYCLE DIAMONDS DOIN DONE DRAMA
 DUDE EAT EGO FAKE FLOOR FRESH FUN HEARD HITTING ICE JAM JOKER KID KNOCK LIT LOOKIN
 MAD MAGAZINE MAMA MISSION MOVES MOVIES NUMB NUMBER PLAYIN REGRET REMINISCING RUNNIN
 SCHOOL SEAT SELECTION SHAME SPOT STACK STARTED STAYING SWITCH SYSTEM TALKIN TALKING
 THINKIN THROW THROWIN TOLD TON
 ABOVE ACROSS AHEAD AIRPLANE ALONG ALREADY ALWAYS ANYBODY ANYTHING ANYWHERE ARRIVE
 BALANCE BEAUTIFUL BECAUSE BEFORE BEHIND BELIEVE BELONG BESIDE BEST BLAZE BLUE BREATHE
 BRIGHT BRIGHTER BUGGIN BURN CALLS CAME CATCH CAUGHT CHASING CHILD CHILDREN CLOCK
 COLD COLORS CONVERSATION COULD COUNTRY CROWDED DANCIN DAYLIGHT DEEP DIFFERENT DOOR
 DREAMER DRIVING DUE DUST EACH EARLY ECHOES ELECTRIC EMPTY ENJOY EVEN EVENING EVER
 FALLING FATHER FEELINGS FELT FIGHT FINALLY FINE FLYING FOLLOW FORGET FOUND FREEDOM
 GEEKED GETTING GLOWING GOLD GOLDEN GOODBYE GOT GREAT GREW GUESS HALF HAPPEN HAPPENED
 HAPPINESS HEAD HELLO HIGHER HISTORY HIT HOME HONEY HURRY INSTEAD ISLAND JUMP KEEPING
 KNEW KNOWS LADY LATER LEAVING LEFT LOOKS LOVED LOVERS MAN MANSION MATTER MEAN MILES
 MINE MINUTE MINUTES MOMENT MORNING MOTHER MOUNTAIN MOUNTAINS MOVING NEAR NEW NIGHTS
 NOBODY NORTH OLD ONCE OPEN OUTSIDE PAIN PAST PEACE PERFECT PHONE PICTURE PLACES
 PLEASE RACKS RAINBOW REACH REALIZE REST RISING RIVER ROADS ROOM RUNNING SAIL SAME
 SAW SAYS SEA SECOND SHINE SHOULDERS SINGING SLEEPING SMALL SOMETIMES SOMEWHERE SORRY
 STANDING STAY STOPPING STREETS STRONGER TAKING TEARS THANK THINGS THOUGHT THOUSAND
 TIMES TOUCH TURNS UNDERSTAND UNTIL WAITING WALKING WARM WATCHING WATER WEEK WIND
 WINDOW WINGS WONDER WRONG WROTE
 ALRIGHT ASLEEP LAZY OKAY SIGHT VIBES WAKE WAVY YESTERDAY SUPER SUNSET SURPRISE THANKS TREES VOICE WAVES WILD WINTER WITNESS YES YOU`)]);
const context=new Set(tokens(`A I AN THE WITH TO IT IS ITS WE MY DO ME OR ON AS SO IF YOU AND OF FOR IN AT
 BE BEEN THEY HE SHE ARE THAT THIS THOSE THESE UP BY NOT BUT OUR YOUR ALL CAN THERE TO
 WERE WAS COULD WOULD SHOULD HAD GOT GET GIVE GAVE SAID OUT GO OFF WHY INTO RE FOR
 IT'S DON'T I'M I'VE I'LL WE'RE I'D AIN'T WON'T CAN'T YOU'RE THAT'S LET'S HERE'S THEY'RE
 WHAT WHICH HOW COME NO SOME HIM HER THEM WHEN JUST WHERE THEN MORE MUCH MAKE LET
 GOES LIKE EACH OTHER REALLY ALWAYS US NEED STILL EVER FROM OVER UNDER EVERY TIL
 BET GON KINDS LIE LIL QUITE SAYIN SINCE SOMETHING SUCH YO THAN MAKE MADE DID HAS HAVE DOES GOTTA WANNA GONNA YA UH OH OOH AH WHO TOO
 AYY BOUT BRO CANNOT COMIN EM GIMME GOIN HONESTLY HUH LOT MAKIN RECKON TAKIN TRYNA WIT YEA YET
 ANY BEEN BOTH DOWN ELSE ENOUGH EVEN FAR FIRST GOES GONE HARD HAS HAVING HIS KIND LAST
 LESS MADE MAY MAYBE MIGHT MOST MUST MYSELF NEW NO ONE ONCE OTHER OURS OWN SHE'S
 HE'S HERE HERE'S HOW'S ISN'T DIDN'T COULDN'T WOULDN'T WASN'T THERE'S YOU'LL YOU'VE
 WE'LL WE'VE WE'D YOU'D HE'D I'LL I'M I'VE IT'LL THEY'LL THEY'VE THAT'S WHAT'S WHERE'S
 DOESN'T HAVEN'T WITHOUT WHILE WHO'S WHOLE YOURSELF INTO EVERYTHING OUT SOMEONE
 THINK FEELS 'CAUSE CAUSE PUT DOING TWO THREE FOUR FIVE JUST BEEN THEM ABOUT NOW`));

export const displayWord=value=>approved.has(value)?value:null;
// Canonical uppercase spelling, ordinary single spaces, no punctuation
// substitutions. The individual-token guard still serves the Signal chapter.
export function displayPhrase(value){
 if(typeof value!=='string'||!value.length||value.length>36)return null;
 const parts=value.split(' ');
 return parts.length<=8&&parts.every(w=>approved.has(w)||context.has(w))&&
  parts.some(w=>approved.has(w))?value:null;
}
export const stageText=cue=>cue?.phrase?displayPhrase(cue.word):displayWord(cue?.word);
function lineWords(input){
 // Reject control codes, substitutions, symbols, non-ASCII lookalikes and
 // unfamiliar language as a whole. Check before converting case.
 if(typeof input!=='string')return [];
 const plain=input.replace(/[’‘]/g,"'").trim();
 if(!plain||plain.length>400||/[^a-zA-Z '.,!?():-]/.test(plain))return [];
 const words=plain.toUpperCase().match(/[A-Z]+(?:'[A-Z]+)*/g)||[];
 if(words.some(w=>!context.has(w)&&!approved.has(w)))return [];
 return words;
}
const anchor=words=>words.filter(w=>approved.has(w)).sort((x,y)=>y.length-x.length)[0]||null;
export function lyricWord(input){return anchor(lineWords(input))}
function review(string){
 const words=lineWords(string),word=anchor(words);
 if(!word)return {word:null};
 const breaks=[];
 for(const sep of string.matchAll(/[,!?:.]+/g)){
  const i=lineWords(string.slice(0,sep.index)).length;
  if(i>0&&i<words.length)breaks.push(i);
 }
 return {word,words,breaks};
}
export function cleanTitle(name,number){
 // Treat the quoted conjunction as a word, never approve individual letters.
 const words=lineWords(name.replace(/['’]n['’]/gi,'and'));
 const prefix=number&&/^\d{1,3}$/.test(number)?number+' ':'';
 return words.length&&words.length<=7?prefix+words.map(x=>x[0]+x.slice(1).toLowerCase()).join(' '):('Local track '+prefix).trim();
}

// LRC times belong to lines. No inferred syllable sync. Discard original
// strings immediately after scoring repetition and selecting reviewed words.
export function parseLRC(text,duration){
 if(typeof text!=='string'||text.length>524288||!(duration>0))return [];
 const shift=Number(text.match(/\[offset:([+-]?\d{1,7})\]/i)?.[1]||0)/1000;
 const groups=new Map(),rows=[];
 for(const line of text.replace(/^\uFEFF/,'').split(/\r\n?|\n/)){
  const stamps=line.match(/^(?:\s*\[\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?\])+/)?.[0];
  if(!stamps)continue;
  const string=line.slice(stamps.length).replace(/<\d{1,3}:[0-5]\d(?:\.\d{1,3})?>/g,'').trim();
  const key=string.toLowerCase().replace(/[.,!?]/g,'').trim();
  if(!groups.has(key))groups.set(key,{id:groups.size,count:0});
  const group=groups.get(key),checked=review(string);
  for(const match of stamps.matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g)){
   const at=+(Number(match[1])*60+Number(match[2])+Number('0.'+(match[3]||0))-shift).toFixed(3);
   if(at<0||at>=duration)continue;
   group.count++;rows.push({at,checked,group,empty:!string});
   if(rows.length>8000)return [];
  }
 }
 const sorted=rows.sort((a,b)=>a.at-b.at),result=[];
 for(const row of sorted){
  const last=result.at(-1);
  if(last?.at===row.at){last.word=null;delete last.words;delete last.breaks;last.empty=false;continue}
  result.push({at:row.at,...row.checked,empty:row.empty,repeat:row.group.count,group:row.group.id});
 }
 return result;
}

// Prefer a few small runs around repeated lines. In a verse with no
// refrain we can still spotlight a clean phrase. Never fill the whole song.
export function hookScore(rows,show,duration){
 if(!rows?.length)return [];
 const blocks=[],candidates=[];
 for(let i=0;i<rows.length;i++){
  const run=[];
  for(let j=i;j<Math.min(rows.length,i+4);j++){
   const row=rows[j],at=row.at;
   const end=Math.min(rows[j+1]?.at??duration,at+3.25,duration,show.finale.start,rows[i].at+10);
   if(row.empty||end-at<.72||at-rows[i].at>8.7||at<1)break;
   if(show.screens.chapters.slice(1).some(c=>c.at-c.lead<end&&c.at+2>at))break;
   const theme=show.screens.reprise;
   if(theme&&[theme.source,theme.at].some(t=>t<end&&t+8>at))break;
   if(show.crowd&&show.crowd.at<end&&show.crowd.at+show.crowd.length>at)break;
   const word=displayWord(row.word);
   run.push({at,end,word,repeat:row.repeat,group:row.group});
   if(run.length>=2){
    const distinct=new Set(run.map(r=>r.word).filter(Boolean)).size;
    const score=run.reduce((s,r)=>s+.35+.9*Math.min(2,r.repeat-1),0)+1.6*distinct+
     (run.some(r=>!r.word)&&distinct ? .5 : 0);
    candidates.push({at:run[0].at,end,score,lines:run.slice()});
   }
  }
 }
 const count=Math.min(4,Math.max(1,Math.round(duration/30)));
 for(const block of candidates.sort((a,b)=>b.score-a.score)){
  if(blocks.some(b=>b.at<block.end+10&&b.end>block.at-10))continue;
  blocks.push(block);if(blocks.length>=count)break;
 }
 for(const [i,b] of blocks.sort((a,b)=>a.at-b.at).entries()){
  const used=new Set();
  b.lines=b.lines.map((line,j)=>{
   const {at,end}=line;
   const word=used.has(line.word)?null:line.word;
   used.add(word);
   const symbol=(show.seed+(show.edition||0)+i+j)%3;
   // Leave room to read the word between the particle entrance and exit.
   const styleId=[0,2,end-at>=1.9?3:0][symbol];
   return {at,end,word,symbol,
    ...(word?{taps:[at],parts:[word],styleId,style:'Hook',wide:styleId===0}:{})};
  });
 }
 return blocks;
}

export function hookAt(blocks,t,calm){
 const block=blocks?.find(b=>t>=b.at&&t<b.end);
 if(!block)return null;
 const line=block.lines.find(c=>t>=c.at&&t<c.end);
 if(!line)return null;
 const word=line.parts?.length===1&&line.parts[0]===line.word?stageText(line):null;
 const type=word?typeAt({cues:[line]},t,calm):null;
 const phase=(t-line.at)/(line.end-line.at);
 const fade=clamp(Math.min(t-line.at,line.end-t)/(calm?.27:.11));
 if(type&&line.phrase)type.enter=type.exit=fade;
 return {word,type,symbol:line.symbol,phase,age:t-line.at,
  gain:line.phrase?fade:clamp(Math.min(phase,1-phase)*(calm?4:9))};
}

// Preserve the order and exact sequence of approved words. Prefer a clause
// boundary over slicing through a phrase. Never invent word-level timestamps.
function pages(row,span){
 const w=row.words;
 if(!w||!row.word||!w.every(v=>approved.has(v)||context.has(v)))return [];
 const text=w.join(' '),one=displayPhrase(text);
 const limit=Math.min(8,Math.max(4,Math.floor(span*3.1)));
 if(one&&w.length<=limit&&((w.length<=6&&text.length<=27)||span<3.1))return [one];
 const fits=(s)=>displayPhrase(s)&&s.length<=31;
 let best=null;
 if(span>=3.1){
  for(let i=2;i<w.length-1;i++){
   const a=w.slice(0,i).join(' '),b=w.slice(i).join(' ');
   if(!fits(a)||!fits(b))continue;
   const score=(row.breaks?.includes(i)?12:0)+(/^(I|I'M|I'VE|YOU|AND|BUT|WE|HE|THEY|SHE|CAUSE)$/.test(w[i])?4:0)
      -Math.abs(i-w.length/2)-.2*Math.abs(a.length-b.length);
   if(!best||score>best.score)best={score,pair:[a,b]};
  }
 }
 if(best)return best.pair;
 if(one&&w.length<=limit)return [one];
 // Very dense lines get one intact clause, never a collection of keywords.
 const breaks=new Set(row.breaks);
 for(let i=3;i<w.length;i++)if(/^(AND|CAUSE|BUT|I|WE|THEY|YOU|SO|WHEN|SINCE|THEN)$/.test(w[i]))breaks.add(i);
 for(const i of breaks){
  const a=w.slice(0,i).join(' '),b=w.slice(i).join(' ');
  if(i>=3&&i<=limit&&fits(a))return [a];
  if(w.length-i>=3&&w.length-i<=limit&&fits(b))return [b];
 }
 return [];
}

function clearUntil(at,end,show){
 const windows=show.screens.chapters.slice(1).map(c=>[c.at-c.lead,c.at+2]);
 const theme=show.screens.reprise,crowd=show.crowd;
 if(theme)for(const t of [theme.source,theme.at])windows.push([t,t+8]);
 if(crowd)windows.push([crowd.at,crowd.at+crowd.length]);
 for(const [start,stop] of windows)if(start<end&&stop>at)end=Math.min(start,end);
 return Math.min(show.finale.start,end);
}

// Short runs of readable wall graphics interleaved with unobstructed stage
// scenes. Keep the best lines in each part of a track, including returns.
export function phraseScore(rows,show,duration){
 if(!rows?.length)return [];
 const choices=[],groups=new Map();
 for(const [i,row] of rows.entries()){
  if(row.empty)continue;
  const at=row.at,end=clearUntil(at,Math.min(rows[i+1]?.at??duration,at+5.6,duration),show);
  if(end-at<1.2)continue;
  const text=pages(row,end-at);
  if(!text.length)continue;
  const area=Math.floor(at/28);
  if(!groups.has(area))groups.set(area,[]);
  const score=1.6*Math.min(3,row.repeat||1)+Math.min(7,row.words.length)*.35+Number(text.length===2);
  groups.get(area).push({at,end,text,i,score});
 }
 for(const group of groups.values()){
  let remaining=15;
  for(const c of group.sort((a,b)=>b.score-a.score||a.at-b.at)){
   if(c.end-c.at>remaining)continue;
   choices.push(c);remaining-=c.end-c.at;
  }
 }
 const blocks=[];
 for(const [n,c] of choices.sort((a,b)=>a.at-b.at).entries()){
  const {at,end,text,i}=c;
  let block=blocks.at(-1);
  if(!block||at-block.end>1.5||end-block.at>15){
   block={at,end,lines:[]};blocks.push(block);
  }
  const symbol=(show.seed+(show.edition||0)+n)%3;
  const split=text.length===2?at+(end-at)*clamp(text[0].length/(text[0].length+text[1].length),.45,.55):end;
  for(const [k,word] of text.entries()){
   const start=k?split:at;
   block.lines.push({at:start,end:k?end:split,word,taps:[start],parts:[word],phrase:true,
    styleId:5+(symbol+k)%3,style:'Phrase',wide:true,symbol});
  }
  block.end=end;
  // Give an ineligible line a brief visual answer without showing fragments.
  const next=rows[i+1];
  if(next&&!next.empty&&!next.word&&next.at===end&&!next.untimed){
   const stop=clearUntil(end,Math.min(rows[i+2]?.at??duration,end+2.3,duration),show);
   if(stop-end>.95){
    block.lines.push({at:end,end:stop,word:null,symbol:(symbol+1)%3});block.end=stop;
   }
  }
 }
 return blocks;
}

// Plain tags carry no time data. Treat them as a source of graphic quotes,
// in source order, with each entrance on a musical beat. Don't claim sync.
export function tagRows(text,map){
 if(!text||text.length>524288)return [];
 const timed=parseLRC(text,map.duration);
 if(timed.length)return timed;
 const lines=text.split(/\r\n?|\n/).map(s=>s.trim()).filter(s=>s&&!/^\[.*\]$/.test(s));
 if(!lines.length||lines.length>8000||!map.beats?.length)return [];
 const rows=[],seen=new Set(),beats=map.beats;
 let k=0;
 for(const [i,line] of lines.entries()){
  const checked=review(line);
  if(!checked.word)continue;
  const label=checked.words.join(' ');
  if(seen.has(label))continue;
  const target=map.duration*(i+.45)/lines.length;
  while(k<beats.length&&beats[k]<Math.max(2,target,(rows.at(-1)?.at??-5)+4))k++;
  if(k>=beats.length||beats[k]>map.duration-2)break;
  seen.add(label);
  rows.push({...checked,at:beats[k],group:i,repeat:1,empty:false,untimed:true});
 }
 return rows;
}
