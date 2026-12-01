/*
  # Content channels: import posts from a creator's own Telegram channel

  A creator adds the bot as an admin of their (usually private) channel. The
  bot webhook links the channel to whoever added the bot, if that person is a
  creator in the app; from then on every new post in the channel lands in the
  creator's Import Inbox, as forwarded messages do. Removing the bot from the
  channel, or unlinking it in the app, stops this.

  ## creator_channels
  One row per linked channel. Written only by the webhook (service role);
  creators can see and unlink (delete) their own.

  ## imported_messages
  - `source_chat_id`: the channel a post came from; 0 for messages sent to the
    bot. Message ids are only unique per chat, so the duplicate guard is now
    (creator, source chat, message id).
  - `source_title`: the channel's name, shown in the inbox.

  Deploy the updated telegram-webhook right after running this.

  Safe to run more than once.
*/

CREATE TABLE IF NOT EXISTS creator_channels (
  chat_id bigint PRIMARY KEY,
  creator_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text,
  username text,
  -- Language of the creator who linked it, for titles like "Video".
  lang text NOT NULL DEFAULT 'ar' CHECK (lang IN ('ar', 'en')),
  linked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS creator_channels_creator_idx ON creator_channels (creator_id);

ALTER TABLE creator_channels ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON creator_channels FROM anon;
REVOKE INSERT, UPDATE ON creator_channels FROM authenticated;
GRANT SELECT, DELETE ON creator_channels TO authenticated;

DROP POLICY IF EXISTS creator_channels_select ON creator_channels;
CREATE POLICY creator_channels_select ON creator_channels FOR SELECT TO authenticated
  USING (creator_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS creator_channels_delete ON creator_channels;
CREATE POLICY creator_channels_delete ON creator_channels FOR DELETE TO authenticated
  USING (creator_id = (SELECT auth.uid()));

ALTER TABLE imported_messages ADD COLUMN IF NOT EXISTS source_chat_id bigint NOT NULL DEFAULT 0;
ALTER TABLE imported_messages ADD COLUMN IF NOT EXISTS source_title text;

DROP INDEX IF EXISTS imported_messages_creator_msg_unique;
CREATE UNIQUE INDEX IF NOT EXISTS imported_messages_source_unique
  ON imported_messages (creator_id, source_chat_id, telegram_message_id);

NOTIFY pgrst, 'reload schema';
