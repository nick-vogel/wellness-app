import type { DataFromCollectionSlug, Payload } from 'payload'

type NamedCollection =
  'exercise-categories' | 'exercises' | 'foods' | 'week-programs' | 'workout-day-templates'

export const findByName = async <Slug extends NamedCollection>(
  payload: Payload,
  collection: Slug,
  name: string,
): Promise<DataFromCollectionSlug<Slug> | undefined> => {
  const found = await payload.find({
    collection,
    where: { name: { equals: name } },
    limit: 1,
    depth: 0,
  })
  return found.docs[0]
}
