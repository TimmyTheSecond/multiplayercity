import { ModalWindow } from './modalWindow.js';
import { SAVE_WINDOW_CLOSED } from './messages.ts';
import { Storage } from './storage.js';

var SaveWindow = ModalWindow(function() {
  var container = document.getElementById('saveSlotsList');
  var createButton = document.getElementById('createSaveSlot');
  var self = this;
  document.getElementById('closeSaveSlots').addEventListener('click', function() { self.close(); });
  createButton.addEventListener('click', function() {
    var input = document.getElementById('saveSlotName');
    var name = input.value.trim();
    if (!name) {
      input.setCustomValidity('Enter a name for this save.');
      input.reportValidity();
      return;
    }
    input.setCustomValidity('');
    try {
      self.game.save(null, name);
      input.value = '';
      self.render();
      self.setStatus('Save created.');
    } catch (error) {
      self.setStatus(error.message || 'Could not create save.');
    }
  });
  container.addEventListener('click', function(event) {
    var button = event.target.closest('button[data-action]');
    if (!button) return;
    var id = button.getAttribute('data-id');
    var action = button.getAttribute('data-action');
    var slot = Storage.getSaveSlots().find(function(entry) { return entry.id === id; });
    if (!slot) return;
    if (action === 'overwrite') {
      if (!window.confirm('Overwrite "' + slot.name + '" with your current city?')) return;
      try {
        self.game.save(id, slot.name);
        self.render();
        self.setStatus('Save overwritten.');
      } catch (error) {
        self.setStatus(error.message || 'Could not overwrite save.');
      }
    } else if (action === 'delete') {
      if (!window.confirm('Delete "' + slot.name + '"? This cannot be undone.')) return;
      Storage.deleteSaveSlot(id);
      self.render();
      self.setStatus('Save deleted.');
    }
  });
});

SaveWindow.prototype.setStatus = function(message) {
  var status = document.getElementById('saveSlotsStatus');
  if (status) status.textContent = message;
};

SaveWindow.prototype.render = function() {
  var list = document.getElementById('saveSlotsList');
  list.style.maxHeight = '45vh';
  list.style.overflowY = 'auto';
  var slots = Storage.getSaveSlots();
  list.innerHTML = '';
  if (!slots.length) {
    list.textContent = 'No saved games yet.';
  }
  slots.forEach(function(slot) {
    var row = document.createElement('div');
    row.className = 'saveSlotRow padding10';
    row.style.borderBottom = '1px solid #bbb';
    var title = document.createElement('strong');
    title.textContent = slot.name;
    var date = document.createElement('small');
    date.textContent = 'Saved ' + new Date(slot.updatedAt).toLocaleString();
    var overwrite = document.createElement('button');
    overwrite.type = 'button';
    overwrite.textContent = 'Overwrite';
    overwrite.setAttribute('data-action', 'overwrite');
    overwrite.setAttribute('data-id', slot.id);
    overwrite.className = 'dialogOK';
    overwrite.style.margin = '6px 6px 0 0';
    var remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Delete';
    remove.setAttribute('data-action', 'delete');
    remove.setAttribute('data-id', slot.id);
    remove.className = 'cancel';
    remove.style.marginTop = '6px';
    row.appendChild(title);
    row.appendChild(document.createElement('br'));
    row.appendChild(date);
    row.appendChild(document.createElement('br'));
    row.appendChild(overwrite);
    row.appendChild(remove);
    list.appendChild(row);
  });
  var createButton = document.getElementById('createSaveSlot');
  var input = document.getElementById('saveSlotName');
  createButton.disabled = slots.length >= Storage.MAX_SAVES;
  input.disabled = slots.length >= Storage.MAX_SAVES;
  if (slots.length >= Storage.MAX_SAVES) this.setStatus('You have reached the 20-save limit. Delete a save to create another.');
  var count = document.getElementById('saveSlotCount');
  if (count) count.textContent = slots.length + ' / ' + Storage.MAX_SAVES + ' saves used';
};

SaveWindow.prototype.open = function(game) {
  this.game = game;
  this.setStatus('');
  this.render();
  this._toggleDisplay();
  var input = document.getElementById('saveSlotName');
  input.value = game.name || 'My Town';
  input.focus();
};

SaveWindow.prototype.close = function() {
  this._toggleDisplay();
  this._emitEvent(SAVE_WINDOW_CLOSED);
};

export { SaveWindow };
