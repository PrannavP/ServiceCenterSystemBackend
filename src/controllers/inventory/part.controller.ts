import { Request, Response } from 'express';
import { db } from '../../config/database.js';
import type { PartRow } from '../../interfaces/inventory/parts/PartRow.js';
import { validatePart } from '../../validations/inventory/PartValidationHelper/ValidationHelper.js';
import { CreateUpdatePartDTO } from '../../interfaces/inventory/parts/part.interface.js';

export const createPart = async (req: Request, res: Response): Promise<void> => {
    const authUser = (req as any).user;
    const created_by = authUser.id;
    const service_center_id = authUser.service_center_id;
    
    try{
        const { name, part_number, is_active, initial_stock, initial_rate } = req.body;

        const dto: CreateUpdatePartDTO = {
            name,
            part_number,
            is_active,
            initial_stock: initial_stock !== undefined && initial_stock !== null && initial_stock !== "" ? Number(initial_stock) : 0,
            initial_rate: initial_rate !== undefined && initial_rate !== null && initial_rate !== "" ? Number(initial_rate) : 0
        };

        const validation = await validatePart(db, dto, false);

        if (!validation.isValid) {
            res.status(validation.statusCode ?? 400).json({
                success: false,
                errors: validation.errors,
                error_code: "1"
            });

            return;
        }

        const queryText = `
            WITH cte_part_insert AS (
                INSERT INTO inv.tbl_part (name, part_number, is_active, created_by, service_center_id, created_at)
                VALUES ($1, $2, $3, $4, $5, NOW())
                RETURNING *
            ),
            cte_part_log AS (
                INSERT INTO inv.tbl_part_log (
                    uid, id, name, part_number, is_active, is_deleted, created_at, updated_at, created_by, updated_by
                )
                SELECT 
                    uid, id, name, part_number, is_active, is_deleted, created_at, updated_at, created_by, updated_by
                FROM cte_part_insert
            ),
            cte_receipt_insert AS (
                INSERT INTO inv.tbl_receipt (transaction_date, remarks, number, is_active, created_by, updated_by, service_center_id)
                SELECT NOW(), 'Initial Stock via Part Creation', 'SYS-INIT-STOCK-' || p.id, true, $4, $4, $5
                FROM cte_part_insert p
                WHERE $6::numeric > 0
                RETURNING *
            ),
            cte_receipt_log AS (
                INSERT INTO inv.tbl_receipt_log (uid, id, transaction_date, remarks, number, is_active, is_deleted, created_at, updated_at, created_by, updated_by)
                SELECT uid, id, transaction_date, remarks, number, is_active, is_deleted, created_at, updated_at, created_by, updated_by
                FROM cte_receipt_insert
            ),
            cte_detail_insert AS (
                INSERT INTO inv.tbl_receipt_detail (receipt_id, receipt_uid, part_id, quantity, rate, total, created_by, updated_by)
                SELECT r.id, r.uid, p.id, $6::numeric, $7::numeric, ($6::numeric * $7::numeric), $4, $4
                FROM cte_receipt_insert r
                CROSS JOIN cte_part_insert p
                RETURNING *
            ),
            cte_detail_log AS (
                INSERT INTO inv.tbl_receipt_detail_log (uid, id, receipt_id, receipt_uid, part_id, quantity, rate, total, is_active, is_deleted, created_at, updated_at, created_by, updated_by)
                SELECT uid, id, receipt_id, receipt_uid, part_id, quantity, rate, total, is_active, is_deleted, created_at, updated_at, created_by, updated_by
                FROM cte_detail_insert
            )
            SELECT * FROM cte_part_insert;
        `;

        const result = await db.query<PartRow>(queryText, [
            name, 
            part_number, 
            is_active, 
            created_by, 
            service_center_id, 
            dto.initial_stock, 
            dto.initial_rate
        ]);

        res.status(201).json({ success: true, data: result.rows[0], error_code: "0", message: "Part created successfully" });
    }catch(err){
        console.error(err)
        res.status(400).json({ success: false, message: "Could not create part.", error_code: "1" });
    }
};

export const getPartById = async (req: Request, res: Response): Promise<void> => {
    try{
        const { id } = req.params;
        const queryText = `
            SELECT p.*, COALESCE(s.available_qty, 0) as initial_stock, COALESCE(s.rate, 0) as initial_rate
            FROM inv.tbl_part p
            LEFT JOIN inv.vw_part_current_stock s ON s.part_id = p.id
            WHERE p.id = $1
        `;
    
        const result = await db.query<PartRow>(queryText, [Number(id)]);
    
        if (result.rows.length === 0) {
            res.status(404).json({ success: false, message: 'Part not found' });
            return;
        }
        
        res.status(200).json({ success: true, data: result.rows[0], error_code: "0" });
    }catch (error){
        console.error(error);
        res.status(500).json({ success: false, message: 'Server Database Error', error_code: "1" });
  }
};

export const updatePart = async (req: Request, res: Response): Promise<void> => {
    const updated_by = (req as any).user?.id;

    try{
        const { id } = req.params;
        
        const { name, part_number, is_active, initial_stock, initial_rate } = req.body;
        
        console.log("UPDATE PART REQUEST BODY:", req.body);

        const dto: CreateUpdatePartDTO = {
            id: Number(req.params.id),
            name: req.body.name,
            part_number: req.body.part_number,
            is_active: req.body.is_active,
        };
        
        if (initial_stock !== undefined && initial_stock !== null && initial_stock !== "") {
            dto.initial_stock = Number(initial_stock);
        }
        
        if (initial_rate !== undefined && initial_rate !== null && initial_rate !== "") {
            dto.initial_rate = Number(initial_rate);
        }
        
        console.log("UPDATE PART DTO:", dto);

        const validation = await validatePart(db, dto, true);

        if (!validation.isValid) {
            res.status(validation.statusCode ?? 400).json({
                success: false,
                errors: validation.errors,
                error_code: "1"
            });

            return;
        }

        const currentStockQuery = await db.query('SELECT COALESCE(available_qty, 0) as available_qty, COALESCE(rate, 0) as rate FROM inv.vw_part_current_stock WHERE part_id = $1', [Number(id)]);
        const currentStock = currentStockQuery.rows.length > 0 ? Number(currentStockQuery.rows[0].available_qty) : 0;
        const currentRate = currentStockQuery.rows.length > 0 ? Number(currentStockQuery.rows[0].rate) : 0;
        
        const targetStock = dto.initial_stock !== undefined ? dto.initial_stock : currentStock;
        const diff = targetStock - currentStock;
        
        const targetRate = dto.initial_rate !== undefined ? dto.initial_rate : currentRate;
        const rateDiff = targetRate - currentRate;
        
        console.log("STOCK CALCULATION:", { currentStock, targetStock, diff, currentRate, targetRate, rateDiff });

        let queryText = 'UPDATE inv.tbl_part SET uid = uuid_generate_v4(), name = $1, part_number = $2, is_active = $3, updated_by = $4, updated_at = NOW() WHERE id = $5 RETURNING *';
        let params: any[] = [name, part_number, is_active, updated_by, Number(id)];

        if (diff !== 0 || rateDiff !== 0) {
            queryText = `
            WITH cte_part_update AS (
                UPDATE inv.tbl_part SET uid = uuid_generate_v4(), name = $1, part_number = $2, is_active = $3, updated_by = $4, updated_at = NOW() WHERE id = $5 RETURNING *
            ),
            cte_part_log AS (
                INSERT INTO inv.tbl_part_log (
                    uid, id, name, part_number, is_active, is_deleted, created_at, updated_at, created_by, updated_by
                )
                SELECT 
                    uid, id, name, part_number, is_active, is_deleted, created_at, updated_at, created_by, updated_by
                FROM cte_part_update
            ),
            cte_receipt_insert AS (
                INSERT INTO inv.tbl_receipt (transaction_date, remarks, number, is_active, created_by, updated_by, service_center_id)
                SELECT NOW(), 'Stock Adjustment via Part Edit', 'SYS-ADJ-STOCK-' || p.id, true, $4, $4, p.service_center_id
                FROM cte_part_update p
                RETURNING *
            ),
            cte_receipt_log AS (
                INSERT INTO inv.tbl_receipt_log (uid, id, transaction_date, remarks, number, is_active, is_deleted, created_at, updated_at, created_by, updated_by)
                SELECT uid, id, transaction_date, remarks, number, is_active, is_deleted, created_at, updated_at, created_by, updated_by
                FROM cte_receipt_insert
            ),
            cte_detail_insert AS (
                INSERT INTO inv.tbl_receipt_detail (receipt_id, receipt_uid, part_id, quantity, rate, total, created_by, updated_by)
                SELECT r.id, r.uid, p.id, $6::numeric, $7::numeric, ($6::numeric * $7::numeric), $4, $4
                FROM cte_receipt_insert r
                CROSS JOIN cte_part_update p
                RETURNING *
            ),
            cte_detail_log AS (
                INSERT INTO inv.tbl_receipt_detail_log (uid, id, receipt_id, receipt_uid, part_id, quantity, rate, total, is_active, is_deleted, created_at, updated_at, created_by, updated_by)
                SELECT uid, id, receipt_id, receipt_uid, part_id, quantity, rate, total, is_active, is_deleted, created_at, updated_at, created_by, updated_by
                FROM cte_detail_insert
            )
            SELECT * FROM cte_part_update;
            `;
            params = [name, part_number, is_active, updated_by, Number(id), diff, (dto.initial_rate || 0)];
        }

        const result = await db.query<PartRow>(queryText, params);
    
        if (result.rows.length === 0){
            res.status(404).json({ success: false, message: 'User not found to update', error_code: "1" });
            
            return;
        }
        
        res.status(200).json({ success: true, data: result.rows[0], error_code: "0", message: "Part updated successfully" });
    }catch (error){
        console.error(error);
        res.status(400).json({ success: false, message: 'Update script failed', error_code: "1" });
    }
};

export const listPart = async (req: Request, res: Response): Promise<void> => {
    try {
        const user = (req as any).user;
        let tenantFilter = "";
        const queryParams: any[] = [];
        
        if (user.user_type !== 'masteradmin') {
            tenantFilter = " AND service_center_id = $1 ";
            queryParams.push(user.service_center_id);
        } else if (req.query.service_center_id) {
            tenantFilter = " AND service_center_id = $1 ";
            queryParams.push(Number(req.query.service_center_id));
        }

        const query = `
            SELECT
                id,
                name,
                part_number,
                is_active,
                created_by,
                created_at,
                updated_by,
                updated_at
            FROM inv.tbl_part
            WHERE is_deleted = FALSE ${tenantFilter}
            ORDER BY created_at DESC;
        `;

        const result = await db.query(query, queryParams);

        res.status(200).json({
            success: true,
            data: {
                items: result.rows,
                total: result.rowCount
            },
            error_code: "0"
        });
    } catch (err) {
        console.error(err);

        res.status(500).json({
            success: false,
            message: "Error while fetching data.",
            error_code: "1"
        });
    }
};

export const uploadPartImage = async (req: Request, res: Response): Promise<void> => {
    const file = (req as any).file;
    if (!file) {
        res.status(400).json({ success: false, message: "No image provided.", error_code: "1" });
        return;
    }
    res.status(201).json({ success: true, data: { url: `/uploads/parts/${file.filename}` }, error_code: "0" });
};

export const deletePart = async (req: Request, res: Response): Promise<void> => {
    const deleted_by = (req as any).user?.id;
    try {
        const { id } = req.params;
        const result = await db.query(
            `UPDATE inv.tbl_part SET is_deleted = TRUE, is_active = FALSE, updated_by = $2, updated_at = NOW() WHERE id = $1 AND is_deleted = FALSE RETURNING id`,
            [Number(id), deleted_by]
        );
        if (result.rowCount === 0) {
            res.status(404).json({ success: false, message: "Part not found.", error_code: "1" });
            return;
        }
        res.status(200).json({ success: true, message: "Part deleted successfully.", error_code: "0" });
    } catch (err) {
        console.error(err);
        res.status(400).json({ success: false, message: "Could not delete part.", error_code: "1" });
    }
};