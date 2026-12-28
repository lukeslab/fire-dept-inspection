import { neon } from "@neondatabase/serverless"
import type { VercelRequest, VercelResponse } from "@vercel/node"

const databaseUrl = process.env.DATABASE_URL

if (!databaseUrl) {
	throw new Error("DATABASE_URL environment variable is not configured.")
}

const sql = neon(databaseUrl)

export default async function handler(
	request: VercelRequest,
	response: VercelResponse,
) {
	try {
		console.log(request.query)
		switch (request.method) {
			case "GET":
				if (request.query.id) {
					return await getInspectionById(request, response)
				}
				return await getAllInspections(request, response)

			case "POST":
				return await createInspection(request, response)

			case "PATCH":
				return await saveInspectionItems(request, response)

			case "DELETE":
				return

			default:
				response.setHeader("Allow", ["GET", "POST", "PATCH", "DELETE"])

				return response.status(405).json({
					error: `Method ${request.method} is not allowed.`,
				})
		}
	} catch (error) {
		console.error("Inspections API error:", error)

		return response.status(500).json({
			error: "An unexpected server error occurred.",
		})
	}
}

async function createInspection(request, response) {
	const { rigId, inspectorId } = request.body

	try {
		const inspection = await sql`
      INSERT INTO inspections (rig_id, inspector_id)
      VALUES
        (${rigId}, ${inspectorId})
      RETURNING
        id AS "inspectionId"
    `

		const { inspectionId } = inspection[0]

		await createInspectionItems(inspectionId, rigId)

		console.log("inspection is:", inspection)

		return response
			.status(200)
			.json({ message: "Inspection created successfully.", data: inspection })
	} catch (error) {
		console.log(error)
	}
}

async function createInspectionItems(inspectionId, rigId) {
	return await sql`
    INSERT INTO inspection_items (
      inspection_id,
      item_name,
      expected
    )
    SELECT
      ${inspectionId},
      e.name,
      e.expected_quantity
    FROM equipment e
    JOIN compartments c
      ON e.compartment_id = c.id
    WHERE c.rig_id = ${rigId}
    RETURNING id
`
}

async function getAllInspections(request, response) {
	const query = await sql`
    SELECT
      i.id,
      i.status,
      i.passed,
      r.name AS "rigName",
      r.model as "rigModel",
      r.image_url AS "rigImageUrl",
      CONCAT(u.first_name, ' ', u.last_name) AS "inspector",
      i.started_at AS "startTime",
      i.completed_at AS "endTime",
      i.items_checked AS "itemsChecked",
      i.total_items AS "totalItems"
    FROM inspections i
    LEFT JOIN rigs r
        ON i.rig_id = r.id
    LEFT JOIN users u
        ON i.inspector_id = u.id
    ORDER BY
      i.started_at DESC,
      r.name DESC
  `

	return response.status(200).json({
		message: `Returning ${query.length} inspections records.`,
		data: query,
	})
}

async function getInspectionById(request, response) {
	const id = request.query.id

	try {
		const [inspection] = await sql`
			SELECT
				i.id,
				i.status,
				i.passed,
				r.name AS "rigName",
				r.model AS "rigModel",
				r.image_url AS "rigImageUrl",
				CONCAT(u.first_name, ' ', u.last_name) AS "inspector",
				i.started_at AS "startTime",
				i.completed_at AS "endTime",
				i.items_checked AS "itemsChecked",
				i.total_items AS "totalItems",

				COALESCE(
					(
						SELECT jsonb_agg(
							jsonb_build_object(
								'id', c.id,
								'name', c.name,
								'groupKey', c.group_key,
								'position', c.position,
								'items', COALESCE(
									(
										SELECT jsonb_agg(
											jsonb_build_object(
												'id', e.id,
												'equipmentName', e.name,
												'expectedQuantity', e.expected_quantity,
												'requiresFunctionalCheck', e.hasfunction
											)
											ORDER BY e.name, e.id
										)
										FROM equipment e
										WHERE e.compartment_id = c.id
									),
									'[]'::jsonb
								)
							)
							ORDER BY c.group_key, c.position, c.id
						)
						FROM compartments c
						WHERE c.rig_id = i.rig_id
					),
					'[]'::jsonb
				) AS compartments

			FROM inspections i
			LEFT JOIN rigs r
					ON i.rig_id = r.id
			LEFT JOIN users u
					ON i.inspector_id = u.id
			WHERE i.id = ${id}
		`
		// COALESCE(
		// 					(
		// 						SELECT jsonb_agg(
		// 							jsonb_build_object(
		// 								'inspectionId', ii.inspection_id,
		// 								'itemId', ii.id,
		// 								'itemName', ii.item_name,
		// 								'expectedQuantity', ii.expected,
		// 								'actualQuantity', ii.actual,
		// 								'isFunctional', ii.is_functional,
		// 								'issuesFound', ii.issues_found,
		// 								'comments', ii.comments
		// 							)
		// 							ORDER BY ii.item_name, ii.id
		// 						)
		// 						FROM inspection_items ii
		// 						WHERE ii.inspection_id = i.id
		// 					),
		// 					'[]'::jsonb
		// 				) AS items

		if (!inspection) {
			return response.status(404).json({
				message: "Inspection not found.",
			})
		}

		return response.status(200).json({
			message: `Returning inspection ${id}.`,
			data: inspection,
		})
	} catch (error) {
		console.error(error)

		return response.status(500).json({
			message: "Failed to fetch inspection.",
		})
	}
}

async function saveInspectionItems(request, response) {
	const inspectionItems = request.body

	const updates = inspectionItems.map((item) => ({
		id: item.itemId,
		inspection_id: item.inspectionId,
		actual: item.actualQuantity,
		is_functional: item.isFunctional,
		issues_found: item.issuesFound?.length ? item.issuesFound.join("\n") : null,
		comments: item.comments,
	}))

	try {
		const updatedItems = await sql`
            UPDATE inspection_items AS item
            SET
                actual = updates.actual,
                is_functional = updates.is_functional,
                issues_found = updates.issues_found,
                comments = updates.comments
            FROM jsonb_to_recordset(
                ${JSON.stringify(updates)}::jsonb
            ) AS updates(
                id UUID,
                inspection_id UUID,
                actual NUMERIC,
                is_functional BOOLEAN,
                issues_found TEXT,
                comments TEXT
            )
            WHERE item.id = updates.id
                AND item.inspection_id = updates.inspection_id
            RETURNING item.id
        `

		return response.status(200).json({
			message: "Inspection items saved.",
			data: updatedItems,
		})
	} catch (error) {
		console.error(error)

		return response.status(500).json({
			message: "Failed to save inspection items.",
		})
	}
}
