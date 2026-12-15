// Read-only comparison after a separately authorized import preserving properties.key.
// Parameters: $supplierA = 'S-001', $supplierB = 'S-002'.
MATCH (a:Supplier {key: $supplierA})-[ra:USES_ACCOUNT]->(account:Account)
MATCH (b:Supplier {key: $supplierB})-[rb:USES_ACCOUNT]->(account)
RETURN a.key AS supplierA, b.key AS supplierB, account.key AS accountKey,
       ra.key AS relationshipA, rb.key AS relationshipB,
       elementId(ra) AS databaseRelationshipA, elementId(rb) AS databaseRelationshipB
ORDER BY accountKey, relationshipA, relationshipB;
