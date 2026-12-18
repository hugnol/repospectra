import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const user = sqliteTable("user", {
	id: integer("id").primaryKey(),
	email: text("email"),
});

export const session = sqliteTable("session", {
	id: text("id").primaryKey(),
	userId: integer("user_id"),
});
