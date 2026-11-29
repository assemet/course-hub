/*
  # Course cover uploads

  Creators upload a cover image from their phone instead of pasting a link.
  Files go to the public Storage bucket `course-covers`, under a folder named
  after the course: `<course_id>/<random>.webp`. The app crops and compresses
  the image first (1280x720), so covers are small.

  - Anyone can view covers (public bucket: they appear on course pages, shared
    links and the Telegram payment form).
  - Only a course's creator can add, replace or delete files in its folder.
  - At most 2 MB per file, images only.

  Existing cover links keep working.

  Safe to run more than once.
*/

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('course-covers', 'course-covers', true, 2097152, ARRAY['image/webp', 'image/jpeg', 'image/png'])
ON CONFLICT (id) DO UPDATE
  SET public = EXCLUDED.public,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

/** True when the first folder of an object path is a course the caller created. */
CREATE OR REPLACE FUNCTION public.owns_cover_path(p_name text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM courses c
    WHERE c.creator_id = auth.uid()
      AND c.id::text = split_part(p_name, '/', 1)
  );
$$;
REVOKE ALL ON FUNCTION public.owns_cover_path(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.owns_cover_path(text) TO authenticated;

DROP POLICY IF EXISTS course_covers_insert ON storage.objects;
CREATE POLICY course_covers_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'course-covers' AND public.owns_cover_path(name));

DROP POLICY IF EXISTS course_covers_update ON storage.objects;
CREATE POLICY course_covers_update ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'course-covers' AND public.owns_cover_path(name))
  WITH CHECK (bucket_id = 'course-covers' AND public.owns_cover_path(name));

DROP POLICY IF EXISTS course_covers_delete ON storage.objects;
CREATE POLICY course_covers_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'course-covers' AND public.owns_cover_path(name));

-- Deleting needs to read the row first; creators see only their own covers
-- through the API (the public URL works for everyone).
DROP POLICY IF EXISTS course_covers_select ON storage.objects;
CREATE POLICY course_covers_select ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'course-covers' AND public.owns_cover_path(name));
