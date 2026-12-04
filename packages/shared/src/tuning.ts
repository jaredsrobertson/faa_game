// All gameplay constants live here. Tune freely in playtests.
export const TUNING = {
  tickRate: 30,
  tickDt: 1 / 30,
  player: {
    radius: 0.5,
    runSpeed: 10.2,       // m/s
    backpedalFactor: 1.0, // CS-style full-speed backpedal; drop to ~0.6 if backpedal-spray dominates
    accelTime: 0.1,       // s to reach full speed on ground
    airControl: 0.7,
    jumpHeight: 1.4,      // m
    gravity: 25,          // m/s^2
    maxFall: 30,          // terminal velocity m/s
    pushApart: 0.5,       // fraction of overlap each sphere resolves
    hopWindow: 0.22,      // s after landing a jump still counts as chained (hold SPACE to bunny hop)
    hopStep: 1.3,         // m/s top speed gained per chained jump
    hopMax: 5.2,          // m/s most that chaining adds
    hopDecay: 14,         // m/s per s the bonus bleeds off once you stay on the ground
    bodyCheckSpeed: 11,   // m/s closing speed that turns a bump into a body-check (just above a run: hopping, boosting, pads)
    bodyCheckImpulse: 1.15, // shove per m/s the faster sphere has on the slower one (a runner flattens someone standing still)
    bodyCheckStun: 0.25,  // s
  },
  hp: {
    max: 100,
    respawnTime: 2,       // s
    respawnBar: 50,       // Fart Bar after respawn
    spawnProtect: 1.5,    // s invulnerable after spawning (attacking ends it early)
    pitDeathY: -3,        // below this = fell in a pit
    killCreditWindow: 5,  // s: last damager gets pit/DoT kills
    spawnGasClear: 0.3,   // gas density at a spawn point that counts as "gassed"
  },
  fart: {
    chargeTime: 4,        // s empty -> full
    killRefund: 50,       // Fart Bar a kill gives back (kills chain)
    drainTime: 3,         // s full -> empty while farting
    minStart: 15,         // Fart Bar needed to START a fart (one already going runs to 0). The bar only refills with the button up.
    puffInterval: 0.1,    // s between puffs
    puffSpeed: 6,         // m/s backward launch
    puffInherit: 0.4,     // fraction of farter velocity puffs inherit (trail stays where laid)
    puffSpread: 1.2,      // m/s random spread
    puffRise: 0.5,        // m/s initial upward drift
    puffDamp: 2.5,        // velocity damping (1/s)
    puffLife: 1.1,        // s a fresh puff flies before settling into the gas field
    puffSettleSpeed: 1.2, // m/s: slower than this (after 0.4 s) settles early
    puffR0: 0.4,          // m radius at birth
    puffR1: 0.9,          // m radius when it settles
    contactDmg: 6,
    contactRate: 5,       // max contact hits/s a single enemy can receive
    contactBurst: 2,      // token bucket cap
    thrustBoost: 3.85,    // m/s forward while farting (ground + air) — movement tech
    airLift: 0.35,        // gravity reduced by this fraction while farting airborne (glide, not hover)
    buttOffset: 0.5,      // m behind center where puffs spawn
    maxPuffs: 400,
  },
  gas: {
    cell: 1.25,           // m per gas field cell (half a map cell)
    puffAmount: 0.38,     // density a settling puff adds
    megaAmount: 1.6,      // density added per cell inside the mega cloud
    megaCloudR: 3.2,      // m radius of the mega cloud
    thickness: 0.55,      // m of gas height per unit density
    maxDensity: 4,
    decay: 6,             // s time constant (gas fades ~63% in this time)
    pour: 7,              // 1/s how fast gas pours off ledges / into pits
    spread: 0.9,          // 1/s how fast gas levels out on flat ground
    fanPush: 1.6,         // 1/s fraction of density fans blow onward
    dps: 18,              // damage/s at density 1 (capped at 1.5x)
    minDensity: 0.04,     // below this a cell is clear
    syncStep: 3,          // net: a cell's level is resent once it moved this many 1/48ths (fresh, gone and new owner always are)
    pitFloor: -1.4,       // gas pools this deep in pits
  },
  mega: {
    radius: 5,
    dmgCenter: 50,
    dmgEdge: 15,
    knockback: 28,        // m/s outward at center on a full-health victim (see launch below)
    knockUp: 0.5,         // how much of the launch goes upward...
    knockLoft: 0.9,       // ...and how steeply: added to the upward direction, so a blast beside you on flat ground still pops you up
    stunTime: 0.3,        // s no move control after being knocked...
    stunPerSpeed: 0.02,   // ...plus this per m/s of launch (a real launch is a ballistic flight, not a shove)
    stunFriction: 8,      // m/s^2 slide decel while stunned (knockback carries)
    launchFwd: 12,        // m/s self-launch forward
    launchUp: 8,          // m/s self-launch up
    cloudPuffs: 18,
    inputBuffer: 0.3,     // s early right-click still fires at 100%
  },
  launch: {               // the more hurt you are, the farther megas and body-checks send you
    perMissing: 1.0,      // extra launch at 0 HP: 1 + this (so x2). Soften them with gas, then send them over the fence.
  },
  pickups: {
    radius: 1.2,          // collect distance beyond player radius, sideways (generous: brushing past one grabs it)
    reachY: 2,            // ...and this far above / below (hopping over one still grabs it)
    respawnDelay: 2,      // s before a grabbed pickup reappears elsewhere
    minPlayerDist: 3,     // m: new spot must be this far from players
    minApart: 10,         // m: pickups try to keep this far from each other
    // count on map at 10 players; scales down, min 1 each
    counts: { pill: 2, egg: 1, chili: 1, prune: 1, fresh: 1, box: 4 },
    zones: 3,             // the arena is cut into zones x zones areas; pickups fill the emptiest area first
    pillHeal: 50,
    pruneTime: 10,        // s of running faster
    pruneMul: 1.35,       // run speed multiplier
    freshTime: 8,         // s immune to gas and fire
    eggMul: 1.5,          // gas damage multiplier
    chiliMul: 1.6,        // thrust + puff launch multiplier
    chiliMegaMul: 1.25,   // ...and how much farther your megas throw people
    buffTime: 12,         // s
  },
  turd: {
    cooldown: 20,         // s between turds
    life: 90,             // s a turd stays on the floor
    maxTotal: 80,         // turds on the map at once (oldest go first)
    maxPerPlayer: 3,      // oldest disappears when exceeded
    popBack: 3,           // m/s backward launch out of the butt
    popUp: 4,             // m/s upward launch
    gravity: 20,
    radius: 0.18,
    triggerR: 1.15,       // m: step this close (xz) to trigger
    slipChance: 0.5,      // chance of slide; otherwise fall on butt (rolled when dropped)
    slideSpeed: 7,        // m/s, no control, no friction
    slideDist: 7,         // m (= 1 s of sliding)
    fallTime: 1,          // s from slip to control again (feet out, backflip, land)
    flipHop: 5.5,         // m/s up when your feet fly out (the backflip's hang time)
    pitCredit: 3,         // s after slipping a pit death counts as a turd kill
  },
  plunger: { pull: 21, up: 5, stun: 0.45 },  // m/s yank toward the thrower
  cork: { time: 4 },                           // s unable to fart or mega
  cushion: { up: 24, push: 5, stun: 0.6, life: 30, gravity: 24 }, // launch from rolling on one; lies 30 s
  combo: {                // style moves: a callout and a harder hit
    dmgMul: 1.5,          // AIR MAIL / SLIP 'N BLAST: damage multiplier
    launchMul: 1.4,       // ...and launch multiplier
    flambeMin: 3,         // enemies caught in one ignition for FLAMBÉ
    flambeBonus: 12,      // extra damage to each of them
  },
  special: {              // special attacks from the ? box (E to throw where you look)
    speed: 16,            // m/s projectile
    seekAfter: 3,         // m flown straight before it homes on the nearest enemy
    seekRange: 45,        // m
    lockSlack: 1.1,       // the server honours a lock-on out to seekRange x this (the thrower saw them a moment ago)
    turn: 7,              // 1/s how hard it steers
    life: 4,              // s before it fizzles (a match ignites where it ends)
    hitR: 0.45,           // m beyond the sphere's radius
    igniteR: 3,           // m: gas this close to the match catches; fire spreads through touching gas
    maxCells: 500,        // fire spread cap (gas cells)
    matchHit: 6,          // damage for being hit by the match itself
    fireBase: 16,         // damage for standing in burning gas...
    fireDense: 22,        // ...plus this per unit density (capped at 1.5)
    poopTime: 5,          // s of uncontrollable pooping
    poopRate: 3,          // turds per second
    poopTurdLife: 45,     // s those turds last
    rocketTime: 5,        // s of uncontrollable farting
    rocketMul: 3,         // thrust multiplier
    rocketHop: 5,         // m/s up whenever a rocket butt touches the ground (it skips along; backing up is ignored)
  },
  hazards: {
    padUp: 27,            // m/s launch up
    padForward: 18,       // m/s launch along your direction of travel (at least; faster if you came in faster)
    fanWind: 11,          // m/s the air moves in a fan lane: carries anyone in it (faster than you can run)
    fanForce: 40,         // m/s^2 extra shove on a knocked-down player in the lane
    fanReach: 5,          // cells of wind in front of a fan
    fanHeight: 4,         // m above the floor the wind reaches
  },
  mutators: {
    lowGravity: 0.4,      // gravity multiplier
  },
  ring: {
    startAt: 60,          // s into an LSS round before the stench ring closes
    shrinkTime: 50,       // s from full arena to minR
    minR: 4,              // m final safe radius
    dps: 12,              // damage/s outside the ring
  },
  match: {
    countdown: 3,         // s frozen before play / each round
    roundIntro: 2,        // s more before each last-sphere-standing round, for its ROUND N call
    roundEnd: 4,          // s between LSS rounds
    results: 12,          // s results shown (public rooms then auto-continue)
    sudden: 60,           // s sudden death after a tied timer
    quickPlayTime: 180,   // s Quick Play match length
  },
  net: {
    reconnectGrace: 30,   // s a dropped player's sphere waits for them
    afkKick: 180,         // s fully idle mid-match (hiding still is fine)
    idleAfter: 0.25,      // s with no input packets (tab hidden) before the server treats you as idle
    snapshotEvery: 1,     // ticks between snapshots (30 Hz, binary)
    matchEvery: 6,        // ticks between match clock updates when nothing else happened
    interp: 0.1,          // s remote players render in the past (3 snapshots: rides out a lost or late one)
    hitEventEvery: 0.3,   // s between 'hit' events for one player standing in gas
    maxConnsPerAddr: 16,  // sockets one address may hold open (a full room of friends on one home connection, plus reconnects)
    maxMsgsPerSec: 120,   // messages/s per socket before it is dropped
    heartbeat: 15,        // s between pings; no pong by the next one = dead socket
    catchUp: 10,          // ticks of late input a player may make up after a stall (330 ms; beyond it the server guesses on)
    catchUpWindow: 30,    // ticks a held tick stays claimable (1 s: late packets are here by then, and time can't be banked)
    catchUpRate: 2,       // most extra ticks made up per server tick (so it shows as a quick slide, not a jump)
    fieldEvery: 4,        // ticks between gas field syncs (7.5 Hz, changed cells only)
    fieldKeyEvery: 300,   // ticks between full gas fields (10 s; also sent when someone joins)
    fieldMaxCells: 384,   // most changed cells in one sync: bounds gas traffic at ~12 KB/s however much is burning
    roomCreateBurst: 5,   // rooms one address may create per roomCreateWindow
    roomCreateWindow: 60, // s
    maxRooms: 100,        // rooms alive at once on this server (beyond that: "server is full")
    joinMissBurst: 10,    // wrong room codes / dead rejoin tokens one address may send per joinMissWindow (code guessing)
    joinMissWindow: 60,   // s
    chatMax: 120,         // chars
    chatBurst: 3,         // messages per chatWindow
    chatWindow: 5,        // s
  },
  camera: {
    thirdDist: 5,
    thirdLift: 0.6,
    firstEyeHeight: 0.25,
    sensitivity: 0.0025,
    pitchMax: 1.45,
  },
} as const;
