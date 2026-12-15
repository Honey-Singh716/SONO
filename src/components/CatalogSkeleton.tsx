export function CatalogSkeleton({ count = 5 }: { count?: number }) {
  return (
    <div className="catalog-skeleton-row" role="status" aria-label="Loading music catalog">
      {Array.from({ length: count }, (_, index) => (
        <div className="catalog-skeleton-card" key={index} aria-hidden="true">
          <div className="catalog-skeleton-art" />
          <div className="catalog-skeleton-line" />
          <div className="catalog-skeleton-line short" />
        </div>
      ))}
    </div>
  );
}
