// Tracks' client rules, with no React and no network: what the views compute from the entities they hold
// (docs/TRACKS_TDD.md, Web views). Everything here is unit-tested in tests/model.test.ts.
//
// A work item has two things that move. Its horizon says when the project means to do it, and is set by a
// person. Its stage says how far along it is, and moves as the work is done. Nothing here turns one into the
// other: the board's columns are horizons, and a card's state line is read from its stage.
export * from './entities';
export * from './layout';
export * from './board';
export * from './state';
export * from './cards';
export * from './filters';
export * from './format';
