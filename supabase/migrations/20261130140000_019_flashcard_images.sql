/*
  # Pictures on flashcards

  Either side of a flashcard can have a picture (a side needs text, a picture
  or both). The app shrinks pictures before uploading (longest side 1024 px).

  Pictures are kept in the private Storage bucket `flashcard-images`, under a
  folder named after the course: `<course_id>/<random>.webp`.

  - Only people who may read the course's content can view them (the creator,
    and for published courses everyone if free, enrolled students if paid).
    The app gets short-lived links for them.
  - Only the course's creator can add, replace or delete them.
  - At most 1 MB per file, images only.

  Safe to run more than once.
*/

ALTER TABLE flashcards ADD COLUMN IF NOT EXISTS front_image text;
ALTER TABLE flashcards ADD COLUMN IF NOT EXISTS back_image text;

-- A side may now be a picture only.
ALTER TABLE flashcards DROP CONSTRAINT IF EXISTS flashcards_front_check;
ALTER TABLE flashcards DROP CONSTRAINT IF EXISTS flashcards_back_check;
ALTER TABLE flashcards DROP CONSTRAINT IF EXISTS flashcards_front_content;
ALTER TABLE flashcards DROP CONSTRAINT IF EXISTS flashcards_back_content;
ALTER TABLE flashcards DROP CONSTRAINT IF EXISTS flashcards_image_paths;
ALTER TABLE flashcards ALTER COLUMN front SET DEFAULT '';
ALTER TABLE flashcards ALTER COLUMN back SET DEFAULT '';
ALTER TABLE flashcards ADD CONSTRAINT flashcards_front_content CHECK (
  char_length(front) <= 500 AND (btrim(front) <> '' OR front_image IS NOT NULL));
ALTER TABLE flashcards ADD CONSTRAINT flashcards_back_content CHECK (
  char_length(back) <= 1000 AND (btrim(back) <> '' OR back_image IS NOT NULL));
ALTER TABLE flashcards ADD CONSTRAINT flashcards_image_paths CHECK (
  (front_image IS NULL OR front_image ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(webp|jpg)$')
  AND (back_image IS NULL OR back_image ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(webp|jpg)$'));

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('flashcard-images', 'flashcard-images', false, 1048576, ARRAY['image/webp', 'image/jpeg'])
ON CONFLICT (id) DO UPDATE
  SET public = EXCLUDED.public,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

/** True when the first folder of an object path is a course whose content the caller may read. */
CREATE OR REPLACE FUNCTION public.can_read_course_path(p_name text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM courses c
    WHERE c.id::text = split_part(p_name, '/', 1)
      AND public.can_read_course_content(c.id)
  );
$$;
REVOKE ALL ON FUNCTION public.can_read_course_path(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_course_path(text) TO authenticated;

-- owns_cover_path (migration 016) checks "first folder is a course I created".
DROP POLICY IF EXISTS flashcard_images_insert ON storage.objects;
CREATE POLICY flashcard_images_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'flashcard-images' AND public.owns_cover_path(name));

DROP POLICY IF EXISTS flashcard_images_update ON storage.objects;
CREATE POLICY flashcard_images_update ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'flashcard-images' AND public.owns_cover_path(name))
  WITH CHECK (bucket_id = 'flashcard-images' AND public.owns_cover_path(name));

DROP POLICY IF EXISTS flashcard_images_delete ON storage.objects;
CREATE POLICY flashcard_images_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'flashcard-images' AND public.owns_cover_path(name));

DROP POLICY IF EXISTS flashcard_images_select ON storage.objects;
CREATE POLICY flashcard_images_select ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'flashcard-images' AND public.can_read_course_path(name));

NOTIFY pgrst, 'reload schema';
