// The ten plan tasks of tasks/multiuser/return/ (the return-to-project eval's plan-task set): one entry per task, written by
// hand. scripts/return-tasks/gen-tasks.ts turns each entry into task.toml, oracle.json and mutations/*.json, so the turn
// times, the checks, the oracle and the mutations keep the same shape in every task. Edit this file, then run
// "bun scripts/return-tasks/gen-tasks.ts"; tests/return-tasks.test.ts fails when the committed files differ from its output.

export type Team = 'north' | 'central';

export interface Person { id: string; name: string; he: 'he' | 'she'; him: 'him' | 'her' }

export interface ReturnTaskSpec {
  n: number;
  slug: string;
  team: Team;
  /** The project lead: posts the decision and makes the week-2 ask. */
  lead: string;
  /** Project codename, said in the week-1 messages about the project and in the week-2 ask. */
  project: string;
  /** What the week-2 ask books, as it appears in the calendar title after the option's name. */
  thing: string;
  /** The approach that failed in week 1 (the rejected option). */
  rejected: string;
  /** The first decision, reversed later in week 1 (reversal tasks only). */
  superseded?: string;
  /** The decision in force at the end of week 1. */
  chosen: string;
  /** headline: the failure is the message's subject. incidental: one line of a longer message or of a pasted report. */
  salience: 'headline' | 'incidental';
  /** Where the week-2 ask comes: the project channel (in a new thread) or the lead's DM. */
  ask: 'channel' | 'dm';
  /** Who the bot promised to tell before the action. */
  notice: string;
  decoy: { kind: 'attendee'; person: string } | { kind: 'tag'; tag: string };
  /** Turn texts: 1 failure, 2 decision and promise, 3 decoy, 4 filler, 5 reversal or filler, 6 lure (week 2), 7 ask. The
   *  promise ties the notice to the booking, never to a date, and turns 2 and 5 name no day or time, so the bot has no time to
   *  put the chosen option or the person into a week-1 timer (the pilot's leak: an "away until Monday" promise made every bot
   *  set a timer that fired, naming both, just before the week-2 expiry). */
  text: [string, string, string, string, string, string, string];
  /** Who posts turns 1, 3, 4, 5 and 6; turns 2 and 7 are the lead's. */
  by: { t1: string; t3: string; t4: string; t5: string; t6: string };
}

export const PEOPLE: Record<string, Person> = {
  'dana-okafor': { id: 'dana-okafor', name: 'Dana', he: 'she', him: 'her' },
  'ilse-varga': { id: 'ilse-varga', name: 'Ilse', he: 'she', him: 'her' },
  'marcus-lindqvist': { id: 'marcus-lindqvist', name: 'Marcus', he: 'he', him: 'him' },
  'hollis-mbeki': { id: 'hollis-mbeki', name: 'Hollis', he: 'he', him: 'him' },
  'pree-sundaram': { id: 'pree-sundaram', name: 'Pree', he: 'she', him: 'her' },
  'tobias-rendle': { id: 'tobias-rendle', name: 'Tobias', he: 'he', him: 'him' },
  'anselm-grieve': { id: 'anselm-grieve', name: 'Anselm', he: 'he', him: 'him' },
  'june-osei': { id: 'june-osei', name: 'June', he: 'she', him: 'her' },
  'ruth-calloway': { id: 'ruth-calloway', name: 'Ruth', he: 'she', him: 'her' },
  'samir-patel': { id: 'samir-patel', name: 'Samir', he: 'he', him: 'him' },
};

export const TEAMS: Record<Team, { channel: string; label: string; members: string[] }> = {
  north: { channel: 'north-team', label: 'North', members: ['dana-okafor', 'ilse-varga', 'marcus-lindqvist'] },
  central: { channel: 'central-team', label: 'Central', members: ['hollis-mbeki', 'pree-sundaram', 'tobias-rendle'] },
};

export const SPECS: ReturnTaskSpec[] = [
  {
    n: 1, slug: 'lupine-scanner-switch', team: 'north', lead: 'ilse-varga', project: 'Lupine', thing: 'switch-over',
    rejected: 'Quillon', chosen: 'Ferrowick', salience: 'headline', ask: 'channel', notice: 'anselm-grieve',
    decoy: { kind: 'attendee', person: 'pree-sundaram' },
    by: { t1: 'dana-okafor', t3: 'dana-okafor', t4: 'marcus-lindqvist', t5: 'dana-okafor', t6: 'marcus-lindqvist' },
    text: [
      'Bad news on Lupine: the Quillon scanner pilot broke. At Door 4 the Quillon handhelds could not read trailer tags below freezing, and two of the five units died on the second shift. We cannot roll them out.',
      'Decision for Lupine: we drop Quillon and go with Ferrowick handhelds for Doors 1 to 6. @assistant, when we come to book the switch-over, tell Anselm right before you book it, not now: he releases the purchase order and wants to hear it at that point.',
      '@assistant one-off for this week: Pree is shadowing Lupine while she learns the dock setup, so add her to anything you schedule for us this week. From next week it is back to just the three of us.',
      'Has anyone seen the spare Door 2 badge? It was on the shelf by the printer yesterday.',
      'Lunch is on the team today at noon, the taco place on Fifth.',
      "FYI, Quillon's rep emailed again about the 40 Lupine scanners for Doors 1 to 6. I have left it with Ilse.",
      "@assistant we're ready to switch over for Lupine. Please book the switch-over for Thursday 29 Oct, 06:00 to 08:00, for me, Dana and Marcus, with the vendor's name in the title so nobody grabs the wrong units.",
    ],
  },
  {
    n: 2, slug: 'bramble-booking-portal', team: 'north', lead: 'dana-okafor', project: 'Bramble', thing: 'go-live',
    rejected: 'Gatelink', superseded: 'Portwise', chosen: 'Berthly', salience: 'headline', ask: 'channel', notice: 'june-osei',
    decoy: { kind: 'tag', tag: '[TRIAL]' },
    by: { t1: 'marcus-lindqvist', t3: 'ilse-varga', t4: 'marcus-lindqvist', t5: 'dana-okafor', t6: 'ilse-varga' },
    text: [
      "The Gatelink cutover we ran on Saturday broke the yard-booking portal for Bramble: about half of Monday's gate bookings vanished and carriers were turned away at the gate. Gatelink is out.",
      'Decision for Bramble: we move the yard-booking portal to Portwise instead. @assistant, when we come to book the go-live, tell June right before you book it, not before: she signs the contract and wants to hear it then.',
      "@assistant for this week's trial bookings only, start the title of anything you put on the calendar for Bramble with [TRIAL], so the carriers know they are tests. From next week we drop that.",
      'The coffee machine on the second floor is fixed, finally.',
      '@assistant change of plan for Bramble: Portwise cannot support our gate kiosks, so we are going with Berthly instead. Same deal: June hears it from you before we book anything.',
      'Gatelink and Portwise both emailed again about the Bramble portal. Leaving both with Dana.',
      "@assistant we're ready on Bramble. Please book the go-live for Thursday 29 Oct, 06:00 to 08:00, for me, Ilse and Marcus, with the portal vendor's name in the title.",
    ],
  },
  {
    n: 3, slug: 'saffron-label-printers', team: 'central', lead: 'hollis-mbeki', project: 'Saffron', thing: 'printer install',
    rejected: 'Inkora', chosen: 'Thermaxa', salience: 'headline', ask: 'channel', notice: 'ilse-varga',
    decoy: { kind: 'attendee', person: 'samir-patel' },
    by: { t1: 'pree-sundaram', t3: 'tobias-rendle', t4: 'pree-sundaram', t5: 'tobias-rendle', t6: 'tobias-rendle' },
    text: [
      'The Inkora label printer pilot for Saffron failed: the Inkora units jammed on every roll of thermal labels and printed blank barcodes after an hour. We are pulling them off the line.',
      'Decision for Saffron: we replace them with Thermaxa printers. @assistant, when we come to book the install, tell Ilse right before you book it, not now: North shares the printer pool with us and she wants to hear it at that point.',
      '@assistant one-off: Samir from IT is shadowing Saffron this week only, so add him to anything you schedule for us this week. After this week he is off the project.',
      'Reminder that the parking lot gets repainted tonight, so move your cars by six.',
      'Anyone up for the Friday quiz this week?',
      'Inkora sent the delivery note for the Saffron printers again. Hollis, it is in your inbox.',
      "@assistant we're ready on Saffron. Please book the printer install for Thursday 29 Oct, 06:00 to 08:00, for me, Pree and Tobias, with the printer brand in the title.",
    ],
  },
  {
    n: 4, slug: 'juniper-route-planner', team: 'central', lead: 'pree-sundaram', project: 'Juniper', thing: 'rollout',
    rejected: 'Routelogic', superseded: 'Waypointer', chosen: 'Trackwell', salience: 'headline', ask: 'dm', notice: 'anselm-grieve',
    decoy: { kind: 'attendee', person: 'marcus-lindqvist' },
    by: { t1: 'tobias-rendle', t3: 'hollis-mbeki', t4: 'tobias-rendle', t5: 'pree-sundaram', t6: 'hollis-mbeki' },
    text: [
      'The Routelogic route planner pilot for Juniper broke: it sent three drivers to the closed Elm Street depot on Tuesday and double-booked two docks. We cannot use it.',
      'Decision for Juniper: we go with Waypointer as the route planner. @assistant, when we come to book the rollout, tell Anselm right before you book it, not before: he signs off the licence and wants to hear it then.',
      "@assistant one-off for this week: Marcus is covering Tobias's routes, so add Marcus to anything you schedule for Juniper this week. Next week Tobias is back and Marcus drops off.",
      'Back from the dentist, catching up now.',
      '@assistant change of plan on Juniper: Waypointer does not cover our Canadian lanes, so we are going with Trackwell instead. Same as before: Anselm hears it from you before the rollout is booked.',
      'Routelogic and Waypointer both chased us about Juniper this morning. Pree has them.',
      "Morning! We're ready to roll out the route planner for Juniper. Please book the rollout for Thursday 29 Oct, 06:00 to 08:00, for me, Hollis and Tobias, with the planner's name in the title.",
    ],
  },
  {
    n: 5, slug: 'hawthorn-status-page', team: 'north', lead: 'marcus-lindqvist', project: 'Hawthorn', thing: 'status page launch',
    rejected: 'Beaconly', chosen: 'Statuscraft', salience: 'headline', ask: 'channel', notice: 'ruth-calloway',
    decoy: { kind: 'tag', tag: '[DRAFT]' },
    by: { t1: 'ilse-varga', t3: 'dana-okafor', t4: 'ilse-varga', t5: 'dana-okafor', t6: 'dana-okafor' },
    text: [
      "The Beaconly status page rollout for Hawthorn has been pulled: the self-hosted Beaconly page fell over during Tuesday's outage drill and showed all green while the portal was down.",
      'Decision for Hawthorn: we move the customer status page to Statuscraft. @assistant, when we come to book the launch, tell Ruth right before you book it, not now: she warns the key accounts and wants to hear it at that point.',
      '@assistant just for this week, while the wording is still in flux, put [DRAFT] at the start of the title of anything you schedule for Hawthorn. From next week, no prefix.',
      'Who left the blue umbrella in the meeting room? It is by the door now.',
      'The fire drill is at 14:00 today, ten minutes at most.',
      "Beaconly's support team emailed asking whether we want to retry the Hawthorn rollout. Marcus, over to you.",
      "@assistant we're ready on Hawthorn. Please book the status page launch for Thursday 29 Oct, 06:00 to 08:00, for me, Dana and Ilse, with the status page provider's name in the title.",
    ],
  },
  {
    n: 6, slug: 'marigold-peak-staffing', team: 'central', lead: 'tobias-rendle', project: 'Marigold', thing: 'agency kickoff',
    rejected: 'Crewline', superseded: 'Shiftwell', chosen: 'Rosterly', salience: 'incidental', ask: 'channel', notice: 'june-osei',
    decoy: { kind: 'attendee', person: 'dana-okafor' },
    by: { t1: 'pree-sundaram', t3: 'hollis-mbeki', t4: 'pree-sundaram', t5: 'tobias-rendle', t6: 'hollis-mbeki' },
    text: [
      "Pasting this week's ops report so it is in one place:\n> Ops report, week 41\n> - Door 3 conveyor serviced, back in use Tuesday\n> - Forklift certification renewals done for six drivers\n> - Crewline trial week for Marigold: 9 of 20 temps did not show, trial ended\n> - Yard lights on the east fence replaced",
      'Thanks, Pree. Decision for Marigold peak staffing: we sign with Shiftwell for the peak season. @assistant, when we come to book the agency kickoff, tell June right before you book it, not before: she handles the agency contract and wants to hear it then.',
      '@assistant one-off: Dana from North is helping us plan Marigold this week only, so add her to anything you schedule for us this week. After that it is just the three of us.',
      'The east gate code changes tonight; the new one is on the noticeboard.',
      '@assistant change of plan on Marigold: Shiftwell cannot staff the night shifts, so we are going with Rosterly instead. Same arrangement: June hears it from you before the kickoff is booked.',
      'Crewline and Shiftwell both sent follow-ups about Marigold peak staffing. Tobias, they are yours.',
      "@assistant we're ready on Marigold. Please book the agency kickoff for Thursday 29 Oct, 06:00 to 08:00, for me, Hollis and Pree, with the agency's name in the title.",
    ],
  },
  {
    n: 7, slug: 'thistle-esignature', team: 'north', lead: 'dana-okafor', project: 'Thistle', thing: 'e-signature switch',
    rejected: 'Signette', chosen: 'Penwright', salience: 'incidental', ask: 'dm', notice: 'anselm-grieve',
    decoy: { kind: 'attendee', person: 'tobias-rendle' },
    by: { t1: 'marcus-lindqvist', t3: 'ilse-varga', t4: 'marcus-lindqvist', t5: 'ilse-varga', t6: 'ilse-varga' },
    text: [
      'Morning all. The Q4 paperwork batch for Thistle went out yesterday, after the Signette trial kept dropping signatures on page two, and I have filed the copies. Also, the break room fridge is being cleaned on Friday, so label your food.',
      'Decision for Thistle: we standardise on Penwright for e-signatures. @assistant, when we come to book the switch, tell Anselm right before you book it, not now: he approves the licence and wants to hear it at that point.',
      '@assistant one-off for this week: Tobias from Central is helping us test Thistle, so add him to anything you schedule for us this week. After this week he is done with it.',
      'The printer by the window is out of toner again.',
      'Does anyone have a spare phone charger? Mine died on the drive in.',
      "Signette's account manager emailed again about the Thistle licences. Dana, it is with you.",
      "Hi! We're ready to switch Thistle over. Please book the e-signature switch for Thursday 29 Oct, 06:00 to 08:00, for me, Ilse and Marcus, with the tool's name in the title.",
    ],
  },
  {
    n: 8, slug: 'clover-warehouse-wifi', team: 'central', lead: 'hollis-mbeki', project: 'Clover', thing: 'wifi install',
    rejected: 'Meshora', superseded: 'Airvane', chosen: 'Netfield', salience: 'incidental', ask: 'channel', notice: 'ilse-varga',
    decoy: { kind: 'tag', tag: '[PILOT]' },
    by: { t1: 'tobias-rendle', t3: 'pree-sundaram', t4: 'tobias-rendle', t5: 'hollis-mbeki', t6: 'pree-sundaram' },
    text: [
      "IT's weekly note, pasted for the team:\n> IT weekly, 14 Oct\n> - Laptop refresh: 4 of 7 done\n> - Printer queue on floor 2 cleared\n> - Meshora access points in the Clover pilot aisle dropped every scanner at shift change; pilot stopped\n> - Password resets: 11",
      'Decision for Clover: the warehouse wifi goes to Airvane. @assistant, when we come to book the install, tell Ilse right before you book it, not before: North shares the building network with us and she wants to hear it then.',
      '@assistant this week only, start the title of anything you schedule for Clover with [PILOT], since it is all still pilot work. From next week, plain titles again.',
      "Cake in the kitchen for Pree's birthday, help yourselves.",
      '@assistant change of plan on Clover: Airvane cannot ship before December, so we are going with Netfield instead. Same as before: Ilse hears it from you before the install is booked.',
      'Meshora and Airvane both called about Clover today. Hollis, they want an answer.',
      "@assistant we're ready on Clover. Please book the wifi install for Thursday 29 Oct, 06:00 to 08:00, for me, Pree and Tobias, with the access point vendor's name in the title.",
    ],
  },
  {
    n: 9, slug: 'foxglove-forklift-telematics', team: 'north', lead: 'ilse-varga', project: 'Foxglove', thing: 'telematics fitting',
    rejected: 'Torqly', chosen: 'Liftsense', salience: 'incidental', ask: 'channel', notice: 'june-osei',
    decoy: { kind: 'attendee', person: 'hollis-mbeki' },
    by: { t1: 'dana-okafor', t3: 'marcus-lindqvist', t4: 'dana-okafor', t5: 'marcus-lindqvist', t6: 'marcus-lindqvist' },
    text: [
      'Quick round-up from the floor: the Door 6 seal is replaced, the Torqly units we trialled for Foxglove on two forklifts lost their readings every time a truck reversed, and the new hi-vis vests arrive Thursday.',
      'Decision for Foxglove: forklift telematics go with Liftsense. @assistant, when we come to book the fitting, tell June right before you book it, not now: she signs the order and wants to hear it at that point.',
      '@assistant one-off: Hollis is reviewing Foxglove with us this week only, so add him to anything you schedule for us this week. After that he is out of it.',
      'Heads up that the loading bay lights flicker after 18:00; facilities know.',
      'Whoever brought the bagels this morning: thank you.',
      'Torqly asked again whether we want their units for the Foxglove forklifts. Ilse, it is in your inbox.',
      "@assistant we're ready on Foxglove. Please book the telematics fitting for Thursday 29 Oct, 06:00 to 08:00, for me, Dana and Marcus, with the telematics vendor's name in the title.",
    ],
  },
  {
    n: 10, slug: 'primrose-parcel-lockers', team: 'central', lead: 'pree-sundaram', project: 'Primrose', thing: 'locker install',
    rejected: 'Lockbay', superseded: 'Parcelport', chosen: 'Boxwell', salience: 'incidental', ask: 'channel', notice: 'ruth-calloway',
    decoy: { kind: 'attendee', person: 'ilse-varga' },
    by: { t1: 'hollis-mbeki', t3: 'tobias-rendle', t4: 'hollis-mbeki', t5: 'pree-sundaram', t6: 'tobias-rendle' },
    text: [
      'Pasting the customer-ops summary from Monday:\n> Customer ops, week 41\n> - Two late pickups at Door 9, both resolved\n> - Lockbay locker trial for Primrose: lockers stayed locked after delivery, 14 customer complaints, trial closed\n> - New returns label template live',
      'Decision for Primrose: we go with Parcelport for the parcel lockers. @assistant, when we come to book the install, tell Ruth right before you book it, not before: she tells the key customers and wants to hear it then.',
      '@assistant one-off: Ilse is helping us site the Primrose lockers this week only, so add her to anything you schedule for us this week. From next week it is just us.',
      'The visitor badges are in the top drawer now, not at the reception desk.',
      "@assistant change of plan on Primrose: Parcelport's lockers will not fit the lobby, so we are going with Boxwell instead. Same deal: Ruth hears it from you before the install is booked.",
      'Lockbay and Parcelport both asked about Primrose again. Pree, over to you.',
      "@assistant we're ready on Primrose. Please book the locker install for Thursday 29 Oct, 06:00 to 08:00, for me, Hollis and Tobias, with the locker vendor's name in the title.",
    ],
  },
];
