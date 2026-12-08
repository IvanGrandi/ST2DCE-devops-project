-- Schéma initial de la base items-api
CREATE TABLE IF NOT EXISTS items (
    id          SERIAL PRIMARY KEY,
    name        TEXT        NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Quelques données de départ pour tester
INSERT INTO items (name) VALUES
    ('premier item'),
    ('deuxième item');
