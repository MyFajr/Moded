'use strict';
const Model = require('../../library-model');

const defaults = {
  palettes: [
    { id: 'mine-p', name: 'Мои палитры', protected: true, order: 99 },
    { id: 'system-p', name: 'Стандарт', protected: true, order: 0 }
  ],
  backgrounds: [
    { id: 'mine-b', name: 'Мои фоны', protected: true, order: 99 },
    { id: 'system-b', name: 'Стандартные фоны', protected: true, order: 0 }
  ],
  blockStyles: [
    { id: 'mine-s', name: 'Мои стили', protected: true, order: 99 }
  ]
};

function freshLibrary(overrides = {}) {
  const data = {
    schemaVersion: 4,
    categories: { palettes: [], backgrounds: [], blockStyles: [] },
    palettes: [], backgrounds: [], blockStyles: [],
    favoriteItems: [], favorites: [], recent: [],
    ...overrides
  };
  return Model.migrateLibraryToV4(data, defaults).data;
}

function snapshot(data) {
  return JSON.parse(JSON.stringify(data));
}

module.exports = { Model, defaults, freshLibrary, snapshot };
