/// <reference path="../pb_data/types.d.ts" />
// Nibble's recipes and who may use them. The apps platform copies this to pb_migrations/nibble_1_nibble.js.
// The rules are the permission model: Nibble's server calls PocketBase with the signed-in person's own token.
// Members are managed by a superuser (admin UI at /_/): viewer reads, editor also writes, manager also deletes.
migrate(
  (app) => {
    const signedIn = '@request.auth.id != "" && @request.auth.verified = true';
    const member = `${signedIn} && @collection.nibble_members.email ?= @request.auth.email`;
    const writer = `${member} && @collection.nibble_members.role ?!= "viewer"`;
    const manager = `${member} && @collection.nibble_members.role ?= "manager"`;

    app.save(new Collection({
      type: 'base',
      name: 'nibble_members',
      // Each person can read their own row only.
      listRule: `${signedIn} && email = @request.auth.email`,
      viewRule: `${signedIn} && email = @request.auth.email`,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      fields: [
        { type: 'email', name: 'email', required: true },
        { type: 'select', name: 'role', required: true, maxSelect: 1, values: ['viewer', 'editor', 'manager'] },
      ],
      indexes: ['CREATE UNIQUE INDEX idx_nibble_members_email ON nibble_members (email)'],
    }));

    app.save(new Collection({
      type: 'base',
      name: 'nibble_recipes',
      listRule: member,
      viewRule: member,
      createRule: writer,
      updateRule: writer,
      deleteRule: manager,
      fields: [
        // 12-character ids come from the earlier database, so old links keep working; new ones are 15.
        { type: 'text', name: 'id', system: true, primaryKey: true, required: true, min: 12, max: 15, pattern: '^[a-z0-9]+$', autogeneratePattern: '[a-z0-9]{15}' },
        { type: 'text', name: 'title', required: true, max: 500 },
        { type: 'json', name: 'tags', maxSize: 20000 },
        { type: 'json', name: 'metadata', required: true, maxSize: 1000000 },
        { type: 'text', name: 'content', max: 500000 },
        // Set by Nibble's server (plain text so that imported history is kept).
        { type: 'text', name: 'created_at', required: true },
        { type: 'text', name: 'updated_at', required: true },
      ],
    }));
  },
  (app) => {
    for (const name of ['nibble_recipes', 'nibble_members']) app.delete(app.findCollectionByNameOrId(name));
  },
);
