/* micropolisJS storage with browser-local save slots. */
import { MiscUtils } from './miscUtils.js';

var getSaveSlots = function() {
  var raw = window.localStorage.getItem(this.SLOTS_KEY);
  var slots = raw ? JSON.parse(raw) : [];
  if (!Array.isArray(slots)) slots = [];

  if (!raw) {
    var legacy = window.localStorage.getItem(this.KEY);
    if (legacy) {
      try {
        var oldSave = JSON.parse(legacy);
        if (oldSave.version !== this.CURRENT_VERSION) this.transitionOldSave(oldSave);
        slots.push({
          id: 'legacy-' + Date.now().toString(36),
          name: String(oldSave.name || 'My Town').slice(0, 24),
          updatedAt: Date.now(),
          data: oldSave
        });
        window.localStorage.setItem(this.SLOTS_KEY, JSON.stringify(slots));
      } catch (error) {
        console.warn('Could not migrate the previous saved game:', error);
      }
    }
  }

  return slots.slice(0, this.MAX_SAVES).map(function(slot) {
    return {id: slot.id, name: slot.name, updatedAt: slot.updatedAt};
  });
};

var readSlots = function() {
  var raw = window.localStorage.getItem(this.SLOTS_KEY);
  var slots = raw ? JSON.parse(raw) : [];
  return Array.isArray(slots) ? slots : [];
};

var getSaveSlot = function(id) {
  var slot = readSlots.call(this).find(function(entry) { return entry.id === id; });
  if (!slot || !slot.data) return null;
  var data = slot.data;
  if (data.version !== this.CURRENT_VERSION) this.transitionOldSave(data);
  data.isSavedGame = true;
  return data;
};

var saveSlot = function(id, name, gameData) {
  getSaveSlots.call(this);
  var slots = readSlots.call(this);
  var existing = id ? slots.find(function(slot) { return slot.id === id; }) : null;
  if (!existing && slots.length >= this.MAX_SAVES) throw new Error('You can only have 20 saved games.');
  gameData.version = this.CURRENT_VERSION;
  var slot = existing || {id: 'save-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7)};
  slot.name = String(name || gameData.name || 'My Town').trim().slice(0, 24) || 'My Town';
  slot.updatedAt = Date.now();
  slot.data = gameData;
  if (!existing) slots.push(slot);
  window.localStorage.setItem(this.SLOTS_KEY, JSON.stringify(slots));
  return {id: slot.id, name: slot.name, updatedAt: slot.updatedAt};
};

var deleteSaveSlot = function(id) {
  var slots = readSlots.call(this);
  var filtered = slots.filter(function(slot) { return slot.id !== id; });
  if (filtered.length === slots.length) return false;
  window.localStorage.setItem(this.SLOTS_KEY, JSON.stringify(filtered));
  return true;
};

var getSavedGame = function() {
  var slots = getSaveSlots.call(this);
  return slots.length ? getSaveSlot.call(this, slots[0].id) : null;
};

var saveGame = function(gameData) {
  return saveSlot.call(this, null, gameData.name, gameData);
};

var transitionOldSave = function(savedGame) {
  switch (savedGame.version) {
    case 1:
      savedGame.everClicked = false;
      /* falls through */
    case 2:
      savedGame.pollutionMaxX = Math.floor(savedGame.width / 2);
      savedGame.pollutionMaxY = Math.floor(savedGame.height / 2);
      savedGame.cityCentreX = Math.floor(savedGame.width / 2);
      savedGame.cityCentreY = Math.floor(savedGame.height / 2);
      break;
    default:
      throw new Error('Unknown save version!');
  }
};

var Storage = {
  getSavedGame: getSavedGame,
  getSaveSlots: getSaveSlots,
  getSaveSlot: getSaveSlot,
  saveSlot: saveSlot,
  deleteSaveSlot: deleteSaveSlot,
  saveGame: saveGame,
  transitionOldSave: transitionOldSave
};

Object.defineProperty(Storage, 'CURRENT_VERSION', MiscUtils.makeConstantDescriptor(3));
Object.defineProperty(Storage, 'KEY', MiscUtils.makeConstantDescriptor('micropolisJSGame'));
Object.defineProperty(Storage, 'SLOTS_KEY', MiscUtils.makeConstantDescriptor('micropolisJSSaveSlotsV1'));
Object.defineProperty(Storage, 'MAX_SAVES', MiscUtils.makeConstantDescriptor(20));
Object.defineProperty(Storage, 'canStore', MiscUtils.makeConstantDescriptor(window.localStorage !== undefined));

export { Storage };
